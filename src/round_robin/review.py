"""Review service — concurrent multi-reviewer LLM dispatch with SSE streaming.

Round-robin's primary value-add for the larger pipeline is hosting *reviewers*:
N independent LLM identities (model + persona) each evaluate the same input,
and their outputs are merged into a verdict for the downstream stage.

This module owns:

* the request / event Pydantic models,
* a TTL-bounded in-memory idempotency cache,
* the bounded-concurrency :class:`ReviewService` that streams structured
  events while reviewers run in parallel.

Event payloads are designed to be consumed by a no-coder Studio dashboard:
plain-English ``status`` strings, monotonic ``elapsed_ms``, ``token_count_so_far``
on every progress tick, machine-readable ``error_code`` + human-readable
``message`` + ``suggested_action`` on failures.

The service is intentionally decoupled from FastAPI so it can be exercised in
isolation by unit tests; the HTTP wrapper lives in :mod:`server`.
"""
from __future__ import annotations

import asyncio
import json
import time
import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from typing import Any, Literal

from pydantic import BaseModel, Field, model_validator

from .lm_client import LMLinkClient, LMLinkError
from .resilience import CircuitOpenError
from .tracing import get_trace_id, new_trace_id, use_trace_id


# ── request / response models ──────────────────────────────────────────────


class ReviewerSpec(BaseModel):
    """Configuration for a single reviewer."""
    id: str = Field(min_length=1, max_length=80)
    model: str = Field(min_length=1)
    persona: str = ""
    system_prompt: str | None = None  # overrides default if set
    temperature: float = 0.5
    max_tokens: int | None = None  # Phase 3 enforces budgets


class ReviewRequest(BaseModel):
    """POST /api/review body."""
    input: str = Field(min_length=1)
    reviewers: list[ReviewerSpec] = Field(min_length=1, max_length=8)
    timeout_seconds: float = Field(default=60.0, gt=0.0, le=600.0)
    idempotency_key: str | None = None
    instructions: str | None = None  # extra system-prompt text appended to default

    @model_validator(mode="after")
    def _unique_reviewer_ids(self) -> "ReviewRequest":
        ids = [r.id for r in self.reviewers]
        if len(ids) != len(set(ids)):
            raise ValueError("reviewer ids must be unique within a request")
        return self


# ── event schema ───────────────────────────────────────────────────────────


EventKind = Literal[
    "REVIEW_QUEUED",
    "REVIEW_REVIEWER_STARTED",
    "REVIEW_PROGRESS",
    "REVIEW_REVIEWER_DONE",
    "REVIEW_DONE",
    "REVIEW_FAILED",
]


class ReviewEvent(BaseModel):
    """Every event emitted on the /api/review SSE stream.

    The schema is flat so a dashboard can render any event without conditional
    parsing of nested shapes. ``payload`` carries event-specific extras.
    """
    event: EventKind
    review_id: str
    trace_id: str
    stage: str = "round-robin"
    status: str  # plain-English: 'queued' | 'in_progress' | 'completed' | 'timeout' | 'failed' | 'circuit_open' | 'partial' | ...
    elapsed_ms: int
    reviewer_id: str | None = None
    token_count_so_far: int | None = None
    payload: dict[str, Any] = Field(default_factory=dict)


def _sse_format(event: ReviewEvent) -> str:
    """Format a ReviewEvent as a single SSE chunk."""
    return f"data: {event.model_dump_json()}\n\n"


# ── idempotency cache ──────────────────────────────────────────────────────


@dataclass
class _CacheEntry:
    expires_at: float
    events: list[ReviewEvent] = field(default_factory=list)
    final_status: str = "queued"


class IdempotencyCache:
    """In-memory TTL cache keyed by ``idempotency_key``.

    Stores the FULL event sequence so a cache hit can replay the same SSE
    stream. Lazy expiry: entries are checked on access. Explicit ``gc()``
    available for tests.
    """

    def __init__(self, ttl_seconds: float = 3600.0, clock: Any = None) -> None:
        self.ttl_seconds = ttl_seconds
        self._clock = clock or time.monotonic
        self._entries: dict[str, _CacheEntry] = {}

    def get(self, key: str) -> _CacheEntry | None:
        entry = self._entries.get(key)
        if entry is None:
            return None
        if entry.expires_at <= self._clock():
            self._entries.pop(key, None)
            return None
        return entry

    def reserve(self, key: str) -> _CacheEntry:
        """Create or replace an entry for ``key``. Returns the new entry so the
        caller can append events as the review progresses."""
        entry = _CacheEntry(expires_at=self._clock() + self.ttl_seconds)
        self._entries[key] = entry
        return entry

    def gc(self) -> int:
        """Drop expired entries. Returns the number removed."""
        now = self._clock()
        dead = [k for k, e in self._entries.items() if e.expires_at <= now]
        for k in dead:
            self._entries.pop(k, None)
        return len(dead)

    def __contains__(self, key: str) -> bool:
        return self.get(key) is not None

    def __len__(self) -> int:
        return len(self._entries)


# ── error envelope ─────────────────────────────────────────────────────────


@dataclass
class ReviewError:
    """Plain-English failure envelope sent in REVIEW_FAILED.payload."""
    error_code: str
    message: str
    suggested_action: str

    def to_payload(self) -> dict[str, Any]:
        return {
            "error_code": self.error_code,
            "message": self.message,
            "suggested_action": self.suggested_action,
        }


# ── review service ─────────────────────────────────────────────────────────


DEFAULT_REVIEWER_SYSTEM_PROMPT = (
    "You are a critical reviewer. Read the input below carefully. Identify "
    "concrete issues, missing pieces, and unjustified assumptions. Respond "
    "with a numbered list of findings followed by an overall verdict on a "
    "single line beginning with 'Verdict: '."
)


class ReviewService:
    """Concurrent reviewer dispatch with bounded concurrency, idempotency,
    and structured SSE streaming.

    Public surface used by the HTTP layer:

    * :meth:`stream` — async generator of :class:`ReviewEvent`
    * :meth:`accept` — admission check (queue-full → False)
    * :attr:`in_flight` / :attr:`max_in_flight` — backpressure state
    * :meth:`snapshot` — health-friendly state dict
    """

    def __init__(
        self,
        client: LMLinkClient,
        *,
        max_in_flight: int = 10,
        per_request_concurrency: int = 4,
        cache_ttl_seconds: float = 3600.0,
        clock: Any = None,
    ) -> None:
        self.client = client
        self.max_in_flight = max_in_flight
        self.per_request_concurrency = per_request_concurrency
        self.cache = IdempotencyCache(ttl_seconds=cache_ttl_seconds, clock=clock)
        self._in_flight = 0
        self._lock = asyncio.Lock()
        self._clock = clock or time.monotonic
        # Queue depth never exceeds in_flight in this in-memory design — kept
        # as a separate counter so /api/health can distinguish "running" from
        # "waiting on LM Studio recovery" once Phase 4 wires queueing in.
        self._queue_depth = 0

    # ── admission ──────────────────────────────────────────────────────

    @property
    def in_flight(self) -> int:
        return self._in_flight

    @property
    def queue_depth(self) -> int:
        return self._queue_depth

    @property
    def saturated(self) -> bool:
        return self._in_flight >= self.max_in_flight

    def snapshot(self) -> dict[str, Any]:
        return {
            "in_flight": self._in_flight,
            "max_in_flight": self.max_in_flight,
            "queue_depth": self._queue_depth,
            "saturated": self.saturated,
            "idempotency_cache_size": len(self.cache),
        }

    # ── streaming ─────────────────────────────────────────────────────

    async def stream(self, req: ReviewRequest) -> AsyncIterator[ReviewEvent]:
        """Yield :class:`ReviewEvent` items for the lifetime of the review.

        Idempotency: if ``req.idempotency_key`` is set and a recent run for the
        same key exists, the cached event sequence is replayed and no new LLM
        calls are made.

        Backpressure: if :attr:`saturated`, the caller (HTTP layer) should
        return 429 *before* invoking ``stream``. ``stream`` itself does not
        admit-or-reject; it assumes admission has already happened.
        """
        # Cache replay.
        if req.idempotency_key:
            entry = self.cache.get(req.idempotency_key)
            if entry is not None and entry.final_status not in {"queued", "in_progress"}:
                for ev in entry.events:
                    yield ev
                return

        review_id = f"rev-{uuid.uuid4().hex[:12]}"
        trace_id = get_trace_id() or new_trace_id()
        # Bind so any outbound LM Studio call from this generator stamps the
        # same trace_id.
        with use_trace_id(trace_id):
            async with self._scope():
                cache_entry = (
                    self.cache.reserve(req.idempotency_key)
                    if req.idempotency_key else None
                )
                started_at = self._clock()

                def _ms() -> int:
                    return int((self._clock() - started_at) * 1000)

                def _emit(
                    kind: EventKind, *, status: str,
                    reviewer_id: str | None = None,
                    token_count_so_far: int | None = None,
                    payload: dict[str, Any] | None = None,
                ) -> ReviewEvent:
                    ev = ReviewEvent(
                        event=kind,
                        review_id=review_id,
                        trace_id=trace_id,
                        status=status,
                        elapsed_ms=_ms(),
                        reviewer_id=reviewer_id,
                        token_count_so_far=token_count_so_far,
                        payload=payload or {},
                    )
                    if cache_entry is not None:
                        cache_entry.events.append(ev)
                        cache_entry.final_status = status
                    return ev

                yield _emit(
                    "REVIEW_QUEUED",
                    status="queued",
                    payload={
                        "num_reviewers": len(req.reviewers),
                        "timeout_seconds": req.timeout_seconds,
                        "message": f"Queued review across {len(req.reviewers)} reviewer(s).",
                    },
                )

                # Per-reviewer queues funnel events back to this generator.
                queue: asyncio.Queue[ReviewEvent | None] = asyncio.Queue()
                sem = asyncio.Semaphore(self.per_request_concurrency)
                results: dict[str, dict[str, Any]] = {}

                async def _run_reviewer(spec: ReviewerSpec) -> None:
                    async with sem:
                        await self._run_one(
                            spec, req, queue, results,
                            review_id=review_id, trace_id=trace_id,
                            started_at=started_at,
                        )

                tasks = [
                    asyncio.create_task(_run_reviewer(r), name=f"reviewer-{r.id}")
                    for r in req.reviewers
                ]

                async def _await_all() -> None:
                    try:
                        await asyncio.gather(*tasks, return_exceptions=True)
                    finally:
                        await queue.put(None)  # sentinel

                drain_task = asyncio.create_task(_await_all(), name="reviewer-drain")

                try:
                    while True:
                        item = await queue.get()
                        if item is None:
                            break
                        # Re-stamp elapsed_ms / cache-store via _emit-style
                        # bookkeeping — but events from workers are already
                        # ReviewEvent. We DO need to record into the cache.
                        if cache_entry is not None:
                            cache_entry.events.append(item)
                            cache_entry.final_status = item.status
                        yield item
                finally:
                    if not drain_task.done():
                        drain_task.cancel()
                    for t in tasks:
                        if not t.done():
                            t.cancel()

                # Determine overall verdict status.
                completed = [
                    r for r in results.values() if r["status"] == "completed"
                ]
                num_done = len(completed)
                num_total = len(req.reviewers)
                if num_done == num_total and num_total > 0:
                    overall_status = "completed"
                elif num_done > 0:
                    overall_status = "partial"
                else:
                    overall_status = "failed"

                merged_text = "\n\n---\n\n".join(
                    f"### Reviewer {results[r.id].get('reviewer_id', r.id)}\n"
                    f"{results[r.id].get('content', '')}"
                    for r in req.reviewers if r.id in results
                    and results[r.id]["status"] == "completed"
                )
                final_payload: dict[str, Any] = {
                    "verdict": {
                        "merged": merged_text,
                        "per_reviewer": [
                            {
                                "reviewer_id": r.id,
                                "model": r.model,
                                "status": results.get(r.id, {}).get("status", "missing"),
                                "content": results.get(r.id, {}).get("content", ""),
                                "token_count": results.get(r.id, {}).get("tokens", 0),
                                "elapsed_ms": results.get(r.id, {}).get("elapsed_ms", 0),
                                "error": results.get(r.id, {}).get("error"),
                            }
                            for r in req.reviewers
                        ],
                    },
                    "total_tokens": sum(
                        r.get("tokens", 0) for r in results.values()
                    ),
                    "num_completed": num_done,
                    "num_failed": num_total - num_done,
                }
                if overall_status == "failed":
                    err = ReviewError(
                        error_code="all_reviewers_failed",
                        message="Every reviewer failed. See per-reviewer errors below.",
                        suggested_action=(
                            "Check LM Studio is reachable, the requested models "
                            "are loaded, and the input is non-empty."
                        ),
                    )
                    final_payload.update(err.to_payload())
                    final_event = _emit(
                        "REVIEW_FAILED",
                        status="failed",
                        token_count_so_far=final_payload["total_tokens"],
                        payload=final_payload,
                    )
                else:
                    final_event = _emit(
                        "REVIEW_DONE",
                        status=overall_status,
                        token_count_so_far=final_payload["total_tokens"],
                        payload=final_payload,
                    )
                yield final_event

    # ── per-reviewer worker ───────────────────────────────────────────

    async def _run_one(
        self,
        spec: ReviewerSpec,
        req: ReviewRequest,
        queue: asyncio.Queue,
        results: dict[str, dict[str, Any]],
        *,
        review_id: str,
        trace_id: str,
        started_at: float,
    ) -> None:
        def _ms() -> int:
            return int((self._clock() - started_at) * 1000)

        def _ev(kind: EventKind, *, status: str,
                token_count_so_far: int | None = None,
                payload: dict[str, Any] | None = None) -> ReviewEvent:
            return ReviewEvent(
                event=kind,
                review_id=review_id,
                trace_id=trace_id,
                status=status,
                elapsed_ms=_ms(),
                reviewer_id=spec.id,
                token_count_so_far=token_count_so_far,
                payload=payload or {},
            )

        await queue.put(_ev(
            "REVIEW_REVIEWER_STARTED",
            status="in_progress",
            token_count_so_far=0,
            payload={"model": spec.model},
        ))

        system_prompt = spec.system_prompt or DEFAULT_REVIEWER_SYSTEM_PROMPT
        if spec.persona:
            system_prompt = f"{system_prompt}\n\nPersona: {spec.persona}"
        if req.instructions:
            system_prompt = f"{system_prompt}\n\nAdditional instructions: {req.instructions}"

        messages = [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": req.input},
        ]

        collected: list[str] = []
        reviewer_started = self._clock()
        try:
            await asyncio.wait_for(
                self._stream_reviewer(spec, messages, queue, _ev, collected),
                timeout=req.timeout_seconds,
            )
        except asyncio.TimeoutError:
            content = "".join(collected)
            elapsed = int((self._clock() - reviewer_started) * 1000)
            results[spec.id] = {
                "reviewer_id": spec.id,
                "status": "timeout",
                "content": content,
                "tokens": len(collected),
                "elapsed_ms": elapsed,
                "error": f"Per-reviewer timeout exceeded ({req.timeout_seconds}s).",
            }
            await queue.put(_ev(
                "REVIEW_REVIEWER_DONE",
                status="timeout",
                token_count_so_far=len(collected),
                payload={
                    "content": content,
                    "elapsed_ms": elapsed,
                    "error": results[spec.id]["error"],
                    "error_code": "reviewer_timeout",
                    "suggested_action": (
                        "Increase timeout_seconds or pick a faster model."
                    ),
                },
            ))
            return
        except CircuitOpenError as exc:
            elapsed = int((self._clock() - reviewer_started) * 1000)
            results[spec.id] = {
                "reviewer_id": spec.id,
                "status": "circuit_open",
                "content": "",
                "tokens": 0,
                "elapsed_ms": elapsed,
                "error": str(exc),
            }
            await queue.put(_ev(
                "REVIEW_REVIEWER_DONE",
                status="circuit_open",
                token_count_so_far=0,
                payload={
                    "content": "",
                    "elapsed_ms": elapsed,
                    "error": str(exc),
                    "error_code": "lm_studio_unavailable",
                    "suggested_action": (
                        "LM Studio is temporarily unavailable. Wait for the "
                        "circuit breaker to close and retry."
                    ),
                },
            ))
            return
        except Exception as exc:  # noqa: BLE001
            elapsed = int((self._clock() - reviewer_started) * 1000)
            results[spec.id] = {
                "reviewer_id": spec.id,
                "status": "failed",
                "content": "".join(collected),
                "tokens": len(collected),
                "elapsed_ms": elapsed,
                "error": f"{type(exc).__name__}: {exc}",
            }
            await queue.put(_ev(
                "REVIEW_REVIEWER_DONE",
                status="failed",
                token_count_so_far=len(collected),
                payload={
                    "content": "".join(collected),
                    "elapsed_ms": elapsed,
                    "error": results[spec.id]["error"],
                    "error_code": "reviewer_failed",
                    "suggested_action": (
                        "Check the model name and LM Studio's loaded models."
                    ),
                },
            ))
            return

        content = "".join(collected)
        tokens_count = len(collected)
        elapsed = int((self._clock() - reviewer_started) * 1000)
        results[spec.id] = {
            "reviewer_id": spec.id,
            "status": "completed",
            "content": content,
            "tokens": tokens_count,
            "elapsed_ms": elapsed,
            "error": None,
        }
        await queue.put(_ev(
            "REVIEW_REVIEWER_DONE",
            status="completed",
            token_count_so_far=tokens_count,
            payload={
                "content": content,
                "elapsed_ms": elapsed,
                "token_count": tokens_count,
            },
        ))

    async def _stream_reviewer(
        self,
        spec: ReviewerSpec,
        messages: list[dict[str, str]],
        queue: asyncio.Queue,
        ev_factory: Any,
        collected: list[str],
    ) -> None:
        """Forward streaming tokens from lm_client to the per-reviewer queue.

        ``collected`` is mutated in place so the caller (``_run_one``) can read
        partial content even after ``asyncio.wait_for`` raises TimeoutError."""
        async for token in self.client.chat_stream(
            messages, model=spec.model, temperature=spec.temperature,
        ):
            collected.append(token)
            await queue.put(ev_factory(
                "REVIEW_PROGRESS",
                status="in_progress",
                token_count_so_far=len(collected),
                payload={"token": token},
            ))

    # ── concurrency scoping ───────────────────────────────────────────

    @property
    def _scope(self):
        service = self

        class _Scope:
            async def __aenter__(self_inner):
                async with service._lock:
                    service._in_flight += 1

            async def __aexit__(self_inner, *exc):
                async with service._lock:
                    service._in_flight = max(0, service._in_flight - 1)
                return False

        return _Scope


__all__ = [
    "DEFAULT_REVIEWER_SYSTEM_PROMPT",
    "EventKind",
    "IdempotencyCache",
    "ReviewError",
    "ReviewEvent",
    "ReviewRequest",
    "ReviewService",
    "ReviewerSpec",
    "_sse_format",
]
