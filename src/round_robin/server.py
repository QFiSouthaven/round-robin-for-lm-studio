"""FastAPI app: serves the desktop UI and exposes REST + WebSocket control surface."""
from __future__ import annotations

import asyncio
import json
import logging
import time
from contextlib import asynccontextmanager
from dataclasses import asdict
from typing import Any

from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import HTMLResponse, JSONResponse, PlainTextResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, ValidationError

from .charlie.workspace import CharlieWorkspace, SandboxError, get_current as charlie_get_current
from .config import STATE_FILE, STATIC_DIR, ensure_dirs
from .health import probe
from .lm_client import LMLinkClient
from .monitoring import ErrorEvent, ErrorMonitor, install_asyncio_exception_handler
from .metrics import METRICS, circuit_state_value, render_prometheus, snapshot
from .resilience import get_session_stats
from .review import (
    ReviewError,
    ReviewEvent,
    ReviewRequest,
    ReviewService,
    _sse_format,
)
from .orchestrator import (
    AgentConfig,
    CharlieConfig,
    Orchestrator,
    RunConfig,
    STATUS_RUNNING,
    STATUS_PAUSED,
)
from .sessions import PresetStore, SessionStore
from .storage import SafeStorage
from .tracing import TraceMiddleware, configure_structlog, get_trace_id
from . import user_config

logger = logging.getLogger(__name__)


class WSHub:
    """Broadcasts JSON events to all connected websockets. Serializes per-socket sends."""

    def __init__(self) -> None:
        self._sockets: set[WebSocket] = set()
        self._locks: dict[WebSocket, asyncio.Lock] = {}

    async def connect(self, ws: WebSocket) -> None:
        await ws.accept()
        self._sockets.add(ws)
        self._locks[ws] = asyncio.Lock()

    def disconnect(self, ws: WebSocket) -> None:
        self._sockets.discard(ws)
        self._locks.pop(ws, None)

    async def broadcast(self, event_type: str, **fields: Any) -> None:
        # NOTE: parameter is `event_type`, not `event`, so callers can pass an
        # `event=...` field in the payload (e.g. `error_logged` carries the
        # ErrorEvent dict under that key) without colliding with the positional.
        payload = json.dumps({"type": event_type, **fields}, default=str)
        dead: list[WebSocket] = []
        for ws in list(self._sockets):
            lock = self._locks.get(ws)
            if lock is None:
                continue
            try:
                async with lock:
                    await ws.send_text(payload)
            except (WebSocketDisconnect, RuntimeError):
                dead.append(ws)
        for ws in dead:
            self.disconnect(ws)


# ── Pydantic request models ─────────────────────────────────────────────────


class AgentBody(BaseModel):
    name: str
    model: str
    persona: str = ""


class CharlieBody(BaseModel):
    enabled: bool = False
    model: str = ""


class StartRunBody(BaseModel):
    theme: str = ""
    agents: list[AgentBody] = Field(min_length=2, max_length=4)
    loop_limit: int = 3
    pause_after_each_turn: bool = False
    auto_retry: int = 0
    auto_retry_backoff_s: float = 2.0
    charlie: CharlieBody = Field(default_factory=CharlieBody)
    intel_collab_directive: bool = True
    intel_anti_rambling: bool = True
    intel_anti_yes_man: bool = True
    intel_redundancy_threshold: float = 0.7
    intel_brief_threshold_tokens: int = 30
    intel_agreement_threshold: int = 2


class ResumeBody(BaseModel):
    injection: str | None = None


class ChoiceBody(BaseModel):
    action: str
    note: str | None = None


class PresetBody(BaseModel):
    name: str
    config: dict


class PresetUpdateBody(BaseModel):
    name: str | None = None
    config: dict | None = None


class SummarizeBody(BaseModel):
    # Defined at MODULE level (not inside create_app) so FastAPI can introspect
    # it as a Pydantic body. When this lived inside the factory, FastAPI fell
    # back to treating `body` as a query parameter and EVERY POST returned 422
    # with `{"detail":[{loc:["query","body"], msg:"Field required", ...}]}` —
    # which the frontend rendered as the infamous "Object: Object: error" toast.
    model: str | None = None
    session_id: str | None = None  # historical session to re-summarize


# ── App factory ─────────────────────────────────────────────────────────────


def create_app() -> FastAPI:
    ensure_dirs()
    configure_structlog()
    hub = WSHub()
    client = LMLinkClient()
    presets = PresetStore()
    sessions = SessionStore()
    monitor = ErrorMonitor()

    # Forward circuit breaker state changes to all WS clients so the dashboard
    # can render LM Studio's reachability without polling /api/health.
    def _on_breaker(kind: str, payload: dict[str, Any]) -> None:
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        loop.create_task(hub.broadcast(kind, **payload))
    client.breaker.add_listener(_on_breaker)

    async def _broadcast_error(event: ErrorEvent) -> None:
        # Defensive: a crash here would be re-recorded by the asyncio loop's
        # exception handler, which would spawn another _broadcast_error task —
        # cascading until the error log fills the disk. Swallow + log instead.
        try:
            await hub.broadcast("error_logged", event=asdict(event))
        except Exception:
            logger.exception("error_logged broadcast failed; not re-recording")

    monitor.set_broadcast(_broadcast_error)

    async def emit(event: str, **fields: Any) -> None:
        # Auto-capture any '*_error' event into the monitor before broadcasting.
        if event.endswith("_error") and "error" in fields:
            category = event[:-len("_error")] or "system"
            monitor.record(category, fields.get("error") or "(no message)", **{
                k: v for k, v in fields.items() if k != "error"
            })
        elif event == "agent_error":
            monitor.record(
                "agent",
                fields.get("message") or fields.get("error") or "(no message)",
                turn=fields.get("turn"),
                agent_name=fields.get("agent_name"),
                error_class=fields.get("error_class"),
                auto_retry=fields.get("auto_retry", False),
            )
        await hub.broadcast(event, **fields)
        if event == "run_done":
            try:
                sessions.save(orch.public_state())
            except Exception as exc:
                logger.exception("session save failed")
                monitor.record("system", f"Session save failed: {exc}")

    orch = Orchestrator(client, emit)
    review_service = ReviewService(client)

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        install_asyncio_exception_handler(monitor)
        try:
            yield
        finally:
            await orch.stop()
            await client.aclose()

    app = FastAPI(title="Round Robin", lifespan=lifespan)
    app.add_middleware(TraceMiddleware)
    app.state.review_service = review_service
    app.state.client = client
    app.state.monitor = monitor
    app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")

    # Cache-busting token: rewritten on every server boot so the browser
    # always re-fetches static assets after the dev rebuilds them.
    _ASSET_VERSION = str(int(time.time()))

    @app.get("/")
    async def index() -> HTMLResponse:
        html = (STATIC_DIR / "index.html").read_text(encoding="utf-8")
        html = html.replace('href="/static/app.css"', f'href="/static/app.css?v={_ASSET_VERSION}"')
        html = html.replace('src="/static/app.js"', f'src="/static/app.js?v={_ASSET_VERSION}"')
        # The index itself should never cache either.
        return HTMLResponse(html, headers={"Cache-Control": "no-store"})

    # ── Health & models ────────────────────────────────────────────────────

    @app.get("/api/health")
    async def get_health(request: Request) -> JSONResponse:
        """Rich health envelope.

        Status semantics (used by the no-coder dashboard's pill colors):
          * ``ok``       — LM Studio reachable, circuit closed, no unhealthy reviewers
          * ``degraded`` — at least one of: circuit half_open/open, an unhealthy
                           reviewer in the registry, or LM Studio temporarily
                           unreachable but not yet ruled "down"
          * ``down``     — LM Studio unreachable AND every tracked reviewer is
                           unhealthy
        """
        cli = request.app.state.client
        svc: ReviewService = request.app.state.review_service
        # ``probe`` is the existing reachability + models survey; we layer
        # additional context on top rather than replace it.
        try:
            base = await probe(cli)
        except Exception as exc:  # never let /api/health 500
            base = {
                "reachable": False, "models": [], "link": None,
                "local_device": None, "error": f"{type(exc).__name__}: {exc}",
            }
        svc_snap = svc.snapshot()
        reviewers = svc_snap["reviewers"]

        breaker_state = "closed"
        breaker_snapshot: dict[str, Any] = {}
        if hasattr(cli, "breaker"):
            breaker_state = cli.breaker.state
            breaker_snapshot = cli.breaker.snapshot()

        any_unhealthy = any(not r["healthy"] for r in reviewers)
        all_unhealthy = bool(reviewers) and all(not r["healthy"] for r in reviewers)
        circuit_unhealthy = breaker_state in ("open", "half_open")
        reachable = bool(base.get("reachable"))

        # "down" requires both LM Studio unreachable AND every tracked
        # reviewer marked unhealthy — i.e. no path through to the model. A
        # tripped breaker alone with no reviewer history is "degraded": the
        # next attempt may succeed once the cooldown expires.
        if (not reachable) and all_unhealthy:
            status = "down"
        elif any_unhealthy or circuit_unhealthy or not reachable:
            status = "degraded"
        else:
            status = "ok"

        recent = monitor.recent(limit=1)
        last_error = recent[0].message if recent else None
        last_error_at = recent[0].timestamp if recent else None

        loaded = None
        for m in base.get("models") or []:
            if m.get("loaded"):
                loaded = m.get("id")
                break

        return JSONResponse({
            "status": status,
            "lm_studio_reachable": reachable,
            "model_loaded": loaded,
            "in_flight": svc_snap["in_flight"],
            "queue_depth": svc_snap["queue_depth"],
            "max_in_flight": svc_snap["max_in_flight"],
            "saturated": svc_snap["saturated"],
            "last_error": last_error,
            "last_error_at": last_error_at,
            "reviewers": [
                {
                    "id": r["id"],
                    "healthy": r["healthy"],
                    "failure_streak": r["failure_streak"],
                    "last_failure_at": r["last_failure_at"],
                    "last_status": r["last_status"],
                }
                for r in reviewers
            ],
            "circuit": breaker_snapshot,
            "trace_id": get_trace_id(),
            "stage": "round-robin",
            # Preserved from the legacy probe() shape so the existing desktop
            # UI keeps rendering models / device tags.
            "models": base.get("models") or [],
            "link": base.get("link"),
            "local_device": base.get("local_device"),
            "error": base.get("error"),
        })

    @app.delete("/api/reviewers/{reviewer_id}/health")
    async def reset_reviewer_health(reviewer_id: str, request: Request) -> JSONResponse:
        """Manually mark a reviewer healthy again. The dashboard exposes this
        as a 'Reset' button next to each unhealthy reviewer."""
        svc: ReviewService = request.app.state.review_service
        svc.health_registry.reset(reviewer_id)
        return JSONResponse({"ok": True, "reviewer_id": reviewer_id})

    @app.get("/api/models")
    async def get_models() -> JSONResponse:
        try:
            models = await client.models()
        except Exception as exc:
            raise HTTPException(status_code=502, detail=str(exc))
        return JSONResponse({"models": models})

    # ── Run control ────────────────────────────────────────────────────────

    _RESUMABLE_STATUSES = {"running", "paused", "awaiting_user"}

    @app.get("/api/state")
    async def get_state() -> JSONResponse:
        if orch.run_id is None:
            saved = SafeStorage.load_json(STATE_FILE, None)
            if isinstance(saved, dict) and saved.get("status") in _RESUMABLE_STATUSES:
                return JSONResponse({"resumable": True, "saved": saved})
        return JSONResponse({"resumable": False, "current": orch.public_state()})

    @app.delete("/api/state")
    async def discard_state() -> JSONResponse:
        # Don't blow away a live run's state
        if orch.is_running():
            raise HTTPException(status_code=409, detail="Cannot discard state of a running run.")
        try:
            STATE_FILE.unlink(missing_ok=True)
            STATE_FILE.with_suffix(STATE_FILE.suffix + ".bak").unlink(missing_ok=True)
        except OSError as exc:
            raise HTTPException(status_code=500, detail=str(exc))
        return JSONResponse({"ok": True})

    # ── User config (UI defaults) ──────────────────────────────────────────

    @app.get("/api/config")
    async def get_user_config() -> JSONResponse:
        return JSONResponse(user_config.load())

    @app.patch("/api/config")
    async def patch_user_config(updates: dict) -> JSONResponse:
        if not isinstance(updates, dict):
            raise HTTPException(status_code=400, detail="Body must be a JSON object.")
        try:
            return JSONResponse(user_config.save(updates))
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.post("/api/run/start")
    async def start_run(body: StartRunBody) -> JSONResponse:
        cfg = RunConfig(
            theme=body.theme,
            agents=[AgentConfig(name=a.name, model=a.model, persona=a.persona) for a in body.agents],
            loop_limit=body.loop_limit,
            pause_after_each_turn=body.pause_after_each_turn,
            auto_retry=body.auto_retry,
            auto_retry_backoff_s=body.auto_retry_backoff_s,
            charlie=CharlieConfig(enabled=body.charlie.enabled, model=body.charlie.model),
            intel_collab_directive=body.intel_collab_directive,
            intel_anti_rambling=body.intel_anti_rambling,
            intel_anti_yes_man=body.intel_anti_yes_man,
            intel_redundancy_threshold=body.intel_redundancy_threshold,
            intel_brief_threshold_tokens=body.intel_brief_threshold_tokens,
            intel_agreement_threshold=body.intel_agreement_threshold,
        )
        try:
            run_id = await orch.start(cfg)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        return JSONResponse({"run_id": run_id})

    @app.post("/api/run/stop")
    async def stop_run() -> JSONResponse:
        await orch.stop()
        return JSONResponse({"ok": True})

    @app.post("/api/run/pause")
    async def pause_run() -> JSONResponse:
        await orch.pause()
        return JSONResponse({"ok": True})

    @app.post("/api/run/resume")
    async def resume_run(body: ResumeBody) -> JSONResponse:
        if orch.status not in (STATUS_PAUSED, STATUS_RUNNING):
            raise HTTPException(status_code=409, detail=f"Cannot resume from {orch.status!r}")
        await orch.resume(injection=body.injection)
        return JSONResponse({"ok": True})

    @app.post("/api/run/choose")
    async def choose(body: ChoiceBody) -> JSONResponse:
        if body.action not in {"retry", "skip", "use_other", "stop"}:
            raise HTTPException(status_code=400, detail="Invalid action.")
        await orch.submit_choice(body.action)
        return JSONResponse({"ok": True})

    # ── Presets ────────────────────────────────────────────────────────────

    @app.get("/api/presets")
    async def list_presets() -> JSONResponse:
        return JSONResponse({"presets": presets.list()})

    @app.post("/api/presets")
    async def create_preset(body: PresetBody) -> JSONResponse:
        try:
            preset = presets.create(body.name, body.config)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        return JSONResponse({"preset": preset})

    @app.patch("/api/presets/{preset_id}")
    async def update_preset(preset_id: str, body: PresetUpdateBody) -> JSONResponse:
        try:
            preset = presets.update(preset_id, name=body.name, config=body.config)
        except KeyError:
            raise HTTPException(status_code=404, detail="Preset not found.")
        return JSONResponse({"preset": preset})

    @app.post("/api/presets/{preset_id}/duplicate")
    async def duplicate_preset(preset_id: str) -> JSONResponse:
        try:
            preset = presets.duplicate(preset_id)
        except KeyError:
            raise HTTPException(status_code=404, detail="Preset not found.")
        return JSONResponse({"preset": preset})

    @app.delete("/api/presets/{preset_id}")
    async def delete_preset(preset_id: str) -> JSONResponse:
        ok = presets.delete(preset_id)
        if not ok:
            raise HTTPException(status_code=404, detail="Preset not found.")
        return JSONResponse({"ok": True})

    @app.get("/api/presets/{preset_id}/export")
    async def export_preset(preset_id: str) -> JSONResponse:
        preset = presets.get(preset_id)
        if not preset:
            raise HTTPException(status_code=404, detail="Preset not found.")
        return JSONResponse(preset)

    @app.post("/api/presets/import")
    async def import_preset(body: dict) -> JSONResponse:
        if not isinstance(body, dict):
            raise HTTPException(status_code=400, detail="Body must be a JSON object.")
        try:
            preset = presets.import_one(body)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        return JSONResponse({"preset": preset})

    # ── Sessions ───────────────────────────────────────────────────────────

    @app.get("/api/sessions")
    async def list_sessions(q: str = "") -> JSONResponse:
        return JSONResponse({"sessions": sessions.search(q) if q else sessions.list()})

    @app.get("/api/sessions/{run_id}")
    async def get_session(run_id: str) -> JSONResponse:
        data = sessions.get(run_id)
        if data is None:
            raise HTTPException(status_code=404, detail="Session not found.")
        return JSONResponse(data)

    @app.delete("/api/sessions/{run_id}")
    async def delete_session(run_id: str) -> JSONResponse:
        ok = sessions.delete(run_id)
        if not ok:
            raise HTTPException(status_code=404, detail="Session not found.")
        return JSONResponse({"ok": True})

    # ── Errors ─────────────────────────────────────────────────────────────

    @app.get("/api/errors")
    async def list_errors(limit: int = 100, category: str | None = None) -> JSONResponse:
        items = monitor.recent(limit=limit, category=category)
        return JSONResponse({
            "errors": [asdict(e) for e in items],
            "stats": monitor.stats(),
        })

    @app.delete("/api/errors")
    async def clear_errors() -> JSONResponse:
        n = monitor.clear()
        return JSONResponse({"cleared": n})

    # Stable mapping from HTTP status codes to machine-readable error_codes
    # and plain-English suggested actions. The dashboard renders error_code as
    # the badge label and message+suggested_action as the body text.
    _ERR_CODE_BY_STATUS: dict[int, str] = {
        400: "bad_request",
        401: "unauthorized",
        403: "forbidden",
        404: "not_found",
        405: "method_not_allowed",
        409: "conflict",
        413: "payload_too_large",
        415: "unsupported_media_type",
        422: "validation_error",
        429: "queue_full",
        500: "internal_error",
        502: "upstream_error",
        503: "lm_studio_unavailable",
        504: "upstream_timeout",
    }
    _SUGGESTED_BY_STATUS: dict[int, str] = {
        400: "Check the request body matches the documented schema.",
        401: "Sign in or supply credentials.",
        403: "You don't have permission for this resource.",
        404: "Verify the path or resource id.",
        409: "Resource is in a state that conflicts with this action.",
        422: "Request body failed validation; check field types and required keys.",
        429: "Retry after the Retry-After interval.",
        500: "Try again. If it persists, check /api/errors for details.",
        502: "Upstream LLM call failed. Check LM Studio is reachable.",
        503: "LM Studio is unreachable; try again once it's back.",
        504: "Upstream LLM call timed out. Increase timeout_seconds or pick a faster model.",
    }

    def _structured_error(
        status_code: int,
        *,
        error_code: str,
        message: str,
        suggested_action: str,
    ) -> JSONResponse:
        return JSONResponse(
            status_code=status_code,
            content={
                "error_code": error_code,
                "message": message,
                "suggested_action": suggested_action,
                "trace_id": get_trace_id(),
                "stage": "round-robin",
            },
            headers={"X-Trace-Id": get_trace_id() or ""},
        )

    @app.exception_handler(HTTPException)
    async def _http_exc(request, exc):  # noqa: ANN001
        # Keep the 422 default from FastAPI's RequestValidationError too, but
        # wrap into the structured envelope so the no-coder dashboard renders
        # uniformly across all error responses.
        return _structured_error(
            exc.status_code,
            error_code=_ERR_CODE_BY_STATUS.get(exc.status_code, "http_error"),
            message=str(exc.detail),
            suggested_action=_SUGGESTED_BY_STATUS.get(
                exc.status_code, "Check the request and retry.",
            ),
        )

    @app.exception_handler(Exception)
    async def _global_exc(request, exc):  # noqa: ANN001
        monitor.record(
            "unhandled",
            f"{type(exc).__name__}: {exc}",
            path=str(request.url.path),
            method=request.method,
        )
        return _structured_error(
            500,
            error_code="internal_error",
            message=f"{type(exc).__name__}: {exc}",
            suggested_action=_SUGGESTED_BY_STATUS[500],
        )

    # ── Review (multi-reviewer SSE) ────────────────────────────────────────
    #
    # This standalone repo owns POST /api/review as a generic SSE
    # multi-reviewer service: body shape {input, reviewers[1-8], ...},
    # response is an SSE event stream with idempotency keys, bounded
    # concurrency, backpressure, and per-reviewer health.
    #
    # The umbrella round-robin repo (C:\Users\Falki\APL\round-robin)
    # serves a *different* code-review feature at POST /api/code-review
    # (renamed 2026-05-07 from /api/review per audit C-3 in
    # APL/prompt-enhancer/docs/AUDIT_REPORT_2026-05-04.md). Body shape
    # there is {layer, purpose, files}; response is non-streaming JSON.
    # Don't add it here without first deciding which repo is canonical.

    @app.post("/api/review")
    async def review_endpoint(request: Request) -> Any:
        # Reach the service via app.state so tests can swap in a stub
        # without re-creating the entire app graph.
        svc: ReviewService = request.app.state.review_service
        # Parse manually so a bad body returns the structured 400 envelope
        # rather than FastAPI's default Pydantic shape (which a no-coder
        # dashboard can't render uniformly).
        try:
            raw = await request.json()
        except json.JSONDecodeError as exc:
            return _structured_error(
                400,
                error_code="invalid_json",
                message=f"Request body is not valid JSON: {exc}",
                suggested_action="Send a JSON object with 'input' and 'reviewers'.",
            )
        try:
            req = ReviewRequest.model_validate(raw)
        except ValidationError as exc:
            first_err = exc.errors()[0] if exc.errors() else {}
            return _structured_error(
                400,
                error_code="invalid_request",
                message=f"Request body failed validation: {first_err.get('msg', 'unknown')}",
                suggested_action=(
                    "Body must include non-empty 'input' and 1-8 'reviewers' "
                    "with unique ids."
                ),
            )

        if svc.saturated:
            return JSONResponse(
                status_code=429,
                content={
                    "error_code": "queue_full",
                    "message": (
                        f"Round-robin is at capacity ({svc.in_flight}/"
                        f"{svc.max_in_flight} reviews in flight)."
                    ),
                    "suggested_action": "Retry after the Retry-After interval.",
                    "trace_id": get_trace_id(),
                    "stage": "round-robin",
                },
                headers={"Retry-After": "5", "X-Trace-Id": get_trace_id() or ""},
            )

        async def _gen():
            try:
                async for ev in svc.stream(req):
                    yield _sse_format(ev)
            except Exception as exc:  # pragma: no cover — safety net
                logger.exception("review stream crashed")
                monitor.record(
                    "review",
                    f"unexpected stream failure: {exc}",
                    error_class=type(exc).__name__,
                )
                fail = ReviewEvent(
                    event="REVIEW_FAILED",
                    review_id="rev-error",
                    trace_id=get_trace_id() or "",
                    status="failed",
                    elapsed_ms=0,
                    payload=ReviewError(
                        error_code="internal_error",
                        message=f"{type(exc).__name__}: {exc}",
                        suggested_action="Check server logs and /api/errors.",
                    ).to_payload(),
                )
                yield _sse_format(fail)

        headers = {
            "Cache-Control": "no-store",
            "X-Accel-Buffering": "no",
            "X-Trace-Id": get_trace_id() or "",
        }
        return StreamingResponse(
            _gen(), media_type="text/event-stream", headers=headers,
        )

    # FastAPI exposes /openapi.json by default; the brief asks for /api/openapi.json
    # too so the Studio dashboard can keep all round-robin endpoints under /api/*.
    @app.get("/api/openapi.json")
    async def api_openapi() -> JSONResponse:
        return JSONResponse(app.openapi())

    # ── Metrics & events ───────────────────────────────────────────────────

    def _refresh_metrics_from_state() -> None:
        """Sync gauges + resilience counters from authoritative sources."""
        svc: ReviewService = app.state.review_service
        METRICS.reviews_in_flight.set(svc.in_flight)
        METRICS.queue_depth.set(svc.queue_depth)
        cli = app.state.client
        if hasattr(cli, "breaker"):
            METRICS.circuit_state.set(circuit_state_value(cli.breaker.state))
        stats = get_session_stats()
        METRICS.retries_total._value = float(stats["retries"])
        METRICS.failures_total._value = float(stats["failures"])
        METRICS.recoveries_total._value = float(stats["recoveries"])

    @app.get("/api/metrics")
    async def metrics_endpoint() -> PlainTextResponse:
        _refresh_metrics_from_state()
        return PlainTextResponse(
            render_prometheus(),
            media_type="text/plain; version=0.0.4",
        )

    @app.get("/api/events")
    async def events_endpoint(request: Request) -> StreamingResponse:
        """Server-Sent Events stream of metric snapshots, one per second.

        The dashboard subscribes once and renders without polling. Disconnects
        are detected via ``request.is_disconnected`` and break the loop."""
        async def _gen():
            while True:
                if await request.is_disconnected():
                    return
                _refresh_metrics_from_state()
                snap = snapshot(extras={"trace_id": get_trace_id()})
                yield f"data: {json.dumps(snap, default=str)}\n\n"
                await asyncio.sleep(1.0)

        return StreamingResponse(
            _gen(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-store",
                "X-Accel-Buffering": "no",
                "X-Trace-Id": get_trace_id() or "",
            },
        )

    # ── Charlie ────────────────────────────────────────────────────────────

    @app.get("/api/charlie/file")
    async def charlie_file(path: str) -> JSONResponse:
        ws = charlie_get_current()
        if ws is None:
            raise HTTPException(status_code=404, detail="No Charlie session active.")
        try:
            return JSONResponse(ws.read(path))
        except SandboxError as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.post("/api/charlie/summarize")
    async def charlie_summarize(body: SummarizeBody) -> JSONResponse:
        transcript = None
        theme = None
        run_id = None
        if body.session_id:
            data = sessions.get(body.session_id)
            if data is None:
                raise HTTPException(status_code=404, detail="Session not found.")
            transcript = data.get("transcript") or []
            theme = (data.get("config") or {}).get("theme") or ""
            run_id = data.get("run_id") or body.session_id
        try:
            path = await orch.regenerate_summary(
                model=body.model,
                transcript=transcript,
                theme=theme,
                run_id=run_id,
            )
        except RuntimeError as exc:
            raise HTTPException(status_code=409, detail=str(exc))
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        except HTTPException:
            raise
        except Exception as exc:
            # Catch-all so unexpected errors surface as a STRING detail rather
            # than tripping the global handler (which returns a non-string body
            # the frontend would render as "[object Object]"). Common cases:
            # LMLinkError wrapping LM Studio 4xx, httpx connect/timeout errors.
            logger.exception("charlie_summarize unexpected failure")
            monitor.record("charlie", f"summarize failure: {exc}",
                           error_class=type(exc).__name__)
            raise HTTPException(status_code=502, detail=f"{type(exc).__name__}: {exc}")
        if not path:
            # Surface Charlie's specific failure (busy / empty response / LLM error)
            # so the user sees something actionable instead of a generic message.
            specific = orch._charlie_agent.last_error
            detail = specific or "Charlie failed to produce a summary."
            # Busy state is a 409 (try-again) rather than 502 (server problem)
            status = 409 if specific and "still summarizing" in specific else 502
            raise HTTPException(status_code=status, detail=detail)
        return JSONResponse({"ok": True, "path": path})

    # ── WebSocket ──────────────────────────────────────────────────────────

    @app.websocket("/ws")
    async def ws_endpoint(websocket: WebSocket) -> None:
        await hub.connect(websocket)
        try:
            await websocket.send_text(json.dumps({
                "type": "hello",
                "state": orch.public_state(),
            }, default=str))
            while True:
                # Keep the connection open. The frontend uses REST for control
                # and the WS only for server→client events.
                msg = await websocket.receive_text()
                if msg == "ping":
                    await websocket.send_text(json.dumps({"type": "pong"}))
        except WebSocketDisconnect:
            pass
        finally:
            hub.disconnect(websocket)

    return app


app = create_app()
