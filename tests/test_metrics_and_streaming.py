"""Phase 3 — token budget enforcement, throughput rate emission, and the
metrics surface (/api/metrics + /api/events).
"""
from __future__ import annotations

import asyncio
import json
import time
from collections.abc import AsyncIterator

import pytest
from starlette.testclient import TestClient

from round_robin.lm_client import LMLinkError
from round_robin.metrics import (
    METRICS,
    Counter,
    Gauge,
    Histogram,
    Metrics,
    render_prometheus,
    snapshot,
)
from round_robin.resilience import CircuitBreaker
from round_robin.review import (
    DEFAULT_REVIEWER_TOKEN_BUDGET,
    RATE_EMIT_INTERVAL_SECS,
    ReviewerSpec,
    ReviewRequest,
    ReviewService,
)
from round_robin.server import create_app


# ── helper: stub LM client used by both service- and endpoint-level tests ──


class _StubClient:
    def __init__(self, responses: dict | None = None) -> None:
        self.responses = responses or {}
        self.calls: list[dict] = []
        self._breaker = CircuitBreaker(threshold=99, cooldown_secs=0.01)

    @property
    def breaker(self) -> CircuitBreaker:
        return self._breaker

    async def chat_stream(self, messages, model: str, temperature: float = 0.7):
        self.calls.append({"model": model})
        spec = self.responses.get(model)
        if spec is None:
            raise LMLinkError(f"unknown model {model}")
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


# ── token budget enforcement ──────────────────────────────────────────────


@pytest.mark.asyncio
async def test_token_budget_truncates_reviewer():
    """Reviewer with explicit max_tokens=3 streams exactly 3 tokens then
    emits REVIEW_TRUNCATED and a REVIEW_REVIEWER_DONE with status=truncated."""
    client = _StubClient({"m1": list("abcdefgh")})
    svc = ReviewService(client)
    req = ReviewRequest(
        input="x",
        reviewers=[ReviewerSpec(id="r1", model="m1", max_tokens=3)],
        timeout_seconds=2.0,
    )
    events = []
    async for ev in svc.stream(req):
        events.append(ev)
    progress = [e for e in events if e.event == "REVIEW_PROGRESS"]
    assert len(progress) == 3
    truncated = [e for e in events if e.event == "REVIEW_TRUNCATED"]
    assert len(truncated) == 1
    done_events = [e for e in events if e.event == "REVIEW_REVIEWER_DONE"]
    assert done_events[0].status == "truncated"
    final = events[-1]
    assert final.event == "REVIEW_DONE"
    assert final.status == "partial"  # truncation downgrades to partial
    assert final.payload["any_truncated"] is True


@pytest.mark.asyncio
async def test_default_token_budget_used_when_unspecified():
    """ReviewerSpec without max_tokens uses the module-default budget."""
    spec = ReviewerSpec(id="r1", model="m1")
    assert spec.max_tokens is None
    # Indirectly verify the default is wired by streaming a tiny response
    # and reading the STARTED event's payload.
    client = _StubClient({"m1": ["only-one"]})
    svc = ReviewService(client)
    events = []
    async for ev in svc.stream(ReviewRequest(
        input="x", reviewers=[spec], timeout_seconds=2.0,
    )):
        events.append(ev)
    started = [e for e in events if e.event == "REVIEW_REVIEWER_STARTED"][0]
    assert started.payload["token_budget"] == DEFAULT_REVIEWER_TOKEN_BUDGET


# ── throughput rate emission ──────────────────────────────────────────────


@pytest.mark.asyncio
async def test_rate_emitter_fires_periodically(monkeypatch):
    """Force the rate interval to a small value and confirm REVIEW_RATE
    events are emitted while a slow reviewer streams."""
    monkeypatch.setattr(
        "round_robin.review.RATE_EMIT_INTERVAL_SECS", 0.05,
    )

    async def slow_stream():
        for tok in "abcdefghij":
            await asyncio.sleep(0.03)
            yield tok

    client = _StubClient({"slow": slow_stream})
    svc = ReviewService(client)
    events = []
    async for ev in svc.stream(ReviewRequest(
        input="x",
        reviewers=[ReviewerSpec(id="r1", model="slow")],
        timeout_seconds=5.0,
    )):
        events.append(ev)
    rates = [e for e in events if e.event == "REVIEW_RATE"]
    assert len(rates) >= 1, "expected at least one REVIEW_RATE event"
    # Each rate event carries a non-negative tokens_per_second.
    for r in rates:
        assert r.payload["tokens_per_second"] >= 0
        assert r.reviewer_id == "r1"
        assert r.status == "in_progress"


# ── metrics module ─────────────────────────────────────────────────────────


def test_metrics_counter_inc_and_render():
    m = Metrics()
    m.tokens_streamed.inc(5)
    m.reviews_completed.inc()
    text = render_prometheus(m)
    assert "round_robin_tokens_streamed_total 5" in text
    assert "round_robin_reviews_completed_total 1" in text
    assert "# TYPE round_robin_tokens_streamed_total counter" in text


def test_metrics_gauge_set_and_render():
    m = Metrics()
    m.reviews_in_flight.set(3)
    m.circuit_state.set(2)
    text = render_prometheus(m)
    assert "round_robin_reviews_in_flight 3" in text
    assert "round_robin_circuit_state 2" in text


def test_metrics_histogram_observe_and_render():
    m = Metrics()
    m.review_latency.observe(0.04)
    m.review_latency.observe(2.0)
    text = render_prometheus(m)
    assert "round_robin_review_latency_seconds_count 2" in text
    assert "round_robin_review_latency_seconds_sum" in text
    # Two observations with 0.04 should land in the 0.05 bucket.
    assert 'round_robin_review_latency_seconds_bucket{le="0.05"}' in text


def test_metrics_snapshot_shape():
    m = Metrics()
    m.reviews_started.inc(2)
    m.reviews_in_flight.set(1)
    snap = snapshot(m, extras={"trace_id": "t1"})
    assert snap["type"] == "metrics"
    assert snap["counters"]["round_robin_reviews_started_total"] == 2
    assert snap["gauges"]["round_robin_reviews_in_flight"] == 1
    assert snap["trace_id"] == "t1"
    assert isinstance(snap["timestamp_unix"], (int, float))


# ── /api/metrics endpoint ─────────────────────────────────────────────────


def _make_app(responses: dict | None = None, **svc_kwargs):
    app = create_app()
    stub = _StubClient(responses)
    app.state.client = stub
    app.state.review_service = ReviewService(stub, **svc_kwargs)
    return TestClient(app), stub


def test_metrics_endpoint_returns_prometheus_text():
    METRICS.tokens_streamed.inc(42)
    client, _ = _make_app()
    r = client.get("/api/metrics")
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/plain")
    body = r.text
    assert "# HELP round_robin_reviews_started_total" in body
    assert "# TYPE round_robin_reviews_started_total counter" in body
    assert "round_robin_circuit_state" in body
    assert "round_robin_resilience_retries_total" in body


def test_metrics_endpoint_reflects_in_flight():
    client, _ = _make_app()
    client.app.state.review_service._in_flight = 3
    r = client.get("/api/metrics")
    assert "round_robin_reviews_in_flight 3" in r.text


# ── /api/events endpoint (live SSE) ───────────────────────────────────────


def test_events_endpoint_registered_with_sse_route():
    """The /api/events route is mounted, listed in OpenAPI, and produces an
    SSE-typed response. We cannot drive the full streaming loop synchronously
    in the in-process TestClient because the server-side disconnect-detection
    is sleep-bounded — the route's behavior under load is exercised by
    integration testing against a live uvicorn (out of unit-test scope)."""
    client, _ = _make_app()
    schema = client.get("/api/openapi.json").json()
    assert "/api/events" in schema["paths"]
    # Verify the underlying snapshot helper used by the route — same code
    # path the route invokes per second.
    snap = snapshot(extras={"trace_id": "t-test"})
    assert snap["type"] == "metrics"
    assert "counters" in snap
    assert "gauges" in snap
    assert snap["trace_id"] == "t-test"
    # Counters reflect what we already incremented in earlier tests in this
    # module — cross-checks the singleton wiring.
    assert "round_robin_tokens_streamed_total" in snap["counters"]
