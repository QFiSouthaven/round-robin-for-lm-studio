"""HTTP-level tests for /api/review.

These exercise the FastAPI wrapper around ReviewService — admission
(429 backpressure), structured 4xx envelopes, /api/openapi.json schema, and
the SSE stream end-to-end via Starlette's TestClient.
"""
from __future__ import annotations

import json
from collections.abc import AsyncIterator

import pytest
from starlette.testclient import TestClient

from round_robin.lm_client import LMLinkError
from round_robin.resilience import CircuitBreaker
from round_robin.review import ReviewService
from round_robin.server import create_app


# ── stub client wired into the app via app.state ──────────────────────────


class _StubClient:
    def __init__(self, responses: dict | None = None) -> None:
        self.responses = responses or {}
        self.calls: list[dict] = []
        self._breaker = CircuitBreaker(threshold=99, cooldown_secs=0.01)

    @property
    def breaker(self) -> CircuitBreaker:
        return self._breaker

    async def chat_stream(self, messages, model: str, temperature: float = 0.7):
        self.calls.append({"model": model, "temperature": temperature})
        spec = self.responses.get(model)
        if spec is None:
            raise LMLinkError(f"unknown model {model}")
        if isinstance(spec, type) and issubclass(spec, BaseException):
            raise spec(f"forced for {model}")
        if callable(spec):
            spec = spec()
        if isinstance(spec, AsyncIterator):
            async for tok in spec:
                yield tok
            return
        for tok in spec:
            yield tok

    async def aclose(self) -> None:
        pass


def _make_app(responses: dict | None = None, **svc_kwargs):
    """Spin up create_app() and swap in a stub-backed ReviewService."""
    app = create_app()
    stub = _StubClient(responses)
    app.state.review_service = ReviewService(stub, **svc_kwargs)
    return TestClient(app), stub


def _parse_sse_lines(text: str) -> list[dict]:
    """Pull JSON payloads out of a captured SSE response body."""
    events = []
    for chunk in text.strip().split("\n\n"):
        for line in chunk.splitlines():
            if line.startswith("data:"):
                events.append(json.loads(line[5:].strip()))
    return events


# ── happy path ─────────────────────────────────────────────────────────────


def test_review_endpoint_streams_events_for_one_reviewer():
    client, _ = _make_app({"m1": ["hi", "!"]})
    body = {
        "input": "review me",
        "reviewers": [{"id": "r1", "model": "m1"}],
        "timeout_seconds": 5.0,
    }
    r = client.post("/api/review", json=body)
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/event-stream")
    assert "X-Trace-Id" in r.headers and r.headers["X-Trace-Id"]
    events = _parse_sse_lines(r.text)
    kinds = [e["event"] for e in events]
    assert kinds[0] == "REVIEW_QUEUED"
    assert kinds[-1] == "REVIEW_DONE"
    assert kinds.count("REVIEW_PROGRESS") == 2


def test_review_endpoint_propagates_inbound_trace_id():
    client, _ = _make_app({"m1": ["x"]})
    r = client.post(
        "/api/review",
        json={"input": "x", "reviewers": [{"id": "r1", "model": "m1"}]},
        headers={"X-Trace-Id": "from-outside"},
    )
    assert r.headers["X-Trace-Id"] == "from-outside"
    events = _parse_sse_lines(r.text)
    assert all(e["trace_id"] == "from-outside" for e in events)


# ── input validation ──────────────────────────────────────────────────────


def test_review_endpoint_400_on_invalid_json():
    client, _ = _make_app()
    r = client.post(
        "/api/review",
        content="not json",
        headers={"content-type": "application/json"},
    )
    assert r.status_code == 400
    body = r.json()
    assert body["error_code"] == "invalid_json"
    assert "trace_id" in body
    assert body["stage"] == "round-robin"


def test_review_endpoint_400_on_empty_input():
    client, _ = _make_app()
    r = client.post(
        "/api/review",
        json={"input": "", "reviewers": [{"id": "r1", "model": "m1"}]},
    )
    assert r.status_code == 400
    body = r.json()
    assert body["error_code"] == "invalid_request"


def test_review_endpoint_400_on_zero_reviewers():
    client, _ = _make_app()
    r = client.post("/api/review", json={"input": "x", "reviewers": []})
    assert r.status_code == 400
    assert r.json()["error_code"] == "invalid_request"


def test_review_endpoint_400_on_duplicate_reviewer_ids():
    client, _ = _make_app()
    r = client.post(
        "/api/review",
        json={
            "input": "x",
            "reviewers": [
                {"id": "dup", "model": "m1"},
                {"id": "dup", "model": "m2"},
            ],
        },
    )
    assert r.status_code == 400


# ── backpressure ───────────────────────────────────────────────────────────


def test_review_endpoint_429_when_saturated():
    client, _ = _make_app({"m1": ["x"]}, max_in_flight=1)
    # Fake saturation by directly manipulating the service.
    client.app.state.review_service._in_flight = 1
    r = client.post(
        "/api/review",
        json={"input": "x", "reviewers": [{"id": "r1", "model": "m1"}]},
    )
    assert r.status_code == 429
    body = r.json()
    assert body["error_code"] == "queue_full"
    assert "Retry-After" in r.headers
    assert int(r.headers["Retry-After"]) > 0


# ── reviewer-level outcomes surfaced via SSE ──────────────────────────────


def test_review_endpoint_unknown_model_marks_review_failed():
    client, _ = _make_app({})  # no models registered
    r = client.post(
        "/api/review",
        json={"input": "x", "reviewers": [{"id": "r1", "model": "ghost"}]},
    )
    assert r.status_code == 200  # SSE always 200; outcome encoded in events
    events = _parse_sse_lines(r.text)
    final = events[-1]
    assert final["event"] == "REVIEW_FAILED"
    assert final["payload"]["error_code"] == "all_reviewers_failed"


def test_review_endpoint_partial_success_marks_overall_partial():
    client, _ = _make_app({"good": ["o", "k"]})  # 'bad' is unknown
    r = client.post(
        "/api/review",
        json={
            "input": "x",
            "reviewers": [
                {"id": "ok", "model": "good"},
                {"id": "bad", "model": "missing"},
            ],
        },
    )
    events = _parse_sse_lines(r.text)
    final = events[-1]
    assert final["event"] == "REVIEW_DONE"
    assert final["status"] == "partial"


# ── idempotency ────────────────────────────────────────────────────────────


def test_review_endpoint_idempotency_replay_skips_lm_calls():
    client, stub = _make_app({"m1": ["o", "k"]})
    body = {
        "input": "x",
        "reviewers": [{"id": "r1", "model": "m1"}],
        "idempotency_key": "key-XYZ",
    }
    r1 = client.post("/api/review", json=body)
    assert r1.status_code == 200
    first_calls = len(stub.calls)
    r2 = client.post("/api/review", json=body)
    assert r2.status_code == 200
    # Cache hit — no new LM calls.
    assert len(stub.calls) == first_calls
    # Both responses produced the same final event status.
    e1 = _parse_sse_lines(r1.text)[-1]
    e2 = _parse_sse_lines(r2.text)[-1]
    assert e1["event"] == e2["event"] == "REVIEW_DONE"


# ── OpenAPI schema ─────────────────────────────────────────────────────────


def test_openapi_alias_lists_review_endpoint():
    client, _ = _make_app()
    r = client.get("/api/openapi.json")
    assert r.status_code == 200
    schema = r.json()
    assert "/api/review" in schema["paths"]
    assert "post" in schema["paths"]["/api/review"]
    # Health and openapi must also be present so the dashboard sees them.
    assert "/api/health" in schema["paths"]
    assert "/api/openapi.json" in schema["paths"]


def test_openapi_alias_returns_valid_json_with_info():
    client, _ = _make_app()
    schema = client.get("/api/openapi.json").json()
    assert "openapi" in schema
    assert "info" in schema
    assert schema["info"]["title"] == "Round Robin"


# ── error envelope shape stable across error paths ────────────────────────


def test_400_envelope_has_required_fields():
    client, _ = _make_app()
    r = client.post(
        "/api/review",
        content="garbage",
        headers={"content-type": "application/json"},
    )
    body = r.json()
    for key in ("error_code", "message", "suggested_action", "trace_id", "stage"):
        assert key in body, f"missing '{key}' in error envelope"


def test_429_envelope_has_required_fields():
    client, _ = _make_app(max_in_flight=1)
    client.app.state.review_service._in_flight = 1
    r = client.post(
        "/api/review",
        json={"input": "x", "reviewers": [{"id": "r1", "model": "m1"}]},
    )
    body = r.json()
    for key in ("error_code", "message", "suggested_action", "trace_id", "stage"):
        assert key in body
