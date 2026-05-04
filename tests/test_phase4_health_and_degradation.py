"""Phase 4 — graceful degradation, per-reviewer health, structured errors.

Covers:
* Reviewer health registry (failure-streak threshold, success reset, cap)
* /api/health rich envelope (status field + every required key)
* Degraded queueing when circuit is open
* Skipping unhealthy reviewers until reset
* Structured 4xx/5xx envelopes from non-review routes too
"""
from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator

import pytest
from starlette.testclient import TestClient

from round_robin.lm_client import LMLinkError
from round_robin.resilience import CircuitBreaker
from round_robin.review import (
    REVIEWER_UNHEALTHY_THRESHOLD,
    ReviewerHealth,
    ReviewerHealthRegistry,
    ReviewerSpec,
    ReviewRequest,
    ReviewService,
)
from round_robin.server import create_app


# ── reviewer health registry (pure unit) ───────────────────────────────────


def test_reviewer_marked_unhealthy_after_threshold_consecutive_failures():
    reg = ReviewerHealthRegistry(threshold=3)
    for _ in range(2):
        reg.record("r1", status="failed", error="boom")
    assert reg.is_healthy("r1") is True
    reg.record("r1", status="failed", error="boom")
    assert reg.is_healthy("r1") is False
    rec = reg.get("r1")
    assert rec.failure_streak == 3
    assert rec.last_failure_at is not None


def test_reviewer_recovers_on_first_success():
    reg = ReviewerHealthRegistry(threshold=2)
    reg.record("r1", status="failed")
    reg.record("r1", status="failed")
    assert reg.is_healthy("r1") is False
    reg.record("r1", status="completed")
    assert reg.is_healthy("r1") is True
    assert reg.get("r1").failure_streak == 0


def test_reviewer_health_truncated_counts_as_success():
    """Truncation means the reviewer streamed output successfully — it
    shouldn't bump the failure streak."""
    reg = ReviewerHealthRegistry(threshold=2)
    reg.record("r1", status="failed")
    reg.record("r1", status="truncated")
    assert reg.is_healthy("r1") is True
    assert reg.get("r1").failure_streak == 0


def test_reviewer_health_registry_caps_size():
    reg = ReviewerHealthRegistry(threshold=2, cap=3)
    for i in range(5):
        reg.record(f"r{i}", status="failed")
    assert len(reg) == 3
    # Oldest entries (r0, r1) should have been evicted.
    assert reg.get("r0") is None
    assert reg.get("r1") is None
    assert reg.get("r4") is not None


def test_reviewer_health_reset_clears_state():
    reg = ReviewerHealthRegistry(threshold=2)
    reg.record("r1", status="failed")
    reg.record("r1", status="failed")
    assert reg.is_healthy("r1") is False
    reg.reset("r1")
    assert reg.get("r1") is None
    assert reg.is_healthy("r1") is True  # absent → assumed healthy


# ── /api/health envelope ───────────────────────────────────────────────────


class _StubClient:
    def __init__(self, *, reachable: bool = True,
                 breaker_threshold: int = 99,
                 cooldown: float = 30.0) -> None:
        self._reachable = reachable
        self._breaker = CircuitBreaker(threshold=breaker_threshold, cooldown_secs=cooldown)
        self.calls: list[dict] = []

    @property
    def breaker(self) -> CircuitBreaker:
        return self._breaker

    async def health(self) -> bool:
        if self._breaker.is_open:
            return False
        return self._reachable

    async def models(self):
        if not self._reachable:
            raise LMLinkError("unreachable")
        return [{"id": "m1", "loaded": True}]

    async def chat_stream(self, messages, model: str, temperature: float = 0.7):
        self.calls.append({"model": model})
        for tok in ("o", "k"):
            yield tok

    async def aclose(self) -> None:
        pass


def _make_app(*, reachable: bool = True,
              breaker_threshold: int = 99,
              cooldown: float = 30.0,
              **svc_kwargs):
    app = create_app()
    stub = _StubClient(
        reachable=reachable,
        breaker_threshold=breaker_threshold,
        cooldown=cooldown,
    )
    app.state.client = stub
    app.state.review_service = ReviewService(stub, **svc_kwargs)
    return TestClient(app), stub


def test_health_status_ok_when_everything_healthy():
    client, _ = _make_app()
    body = client.get("/api/health").json()
    assert body["status"] == "ok"
    assert body["lm_studio_reachable"] is True
    assert body["in_flight"] == 0
    assert body["queue_depth"] == 0
    assert body["circuit"]["state"] == "closed"
    assert body["reviewers"] == []
    assert "trace_id" in body
    assert body["stage"] == "round-robin"


def test_health_status_degraded_when_circuit_open():
    client, stub = _make_app(breaker_threshold=1)
    stub.breaker.record_failure()
    assert stub.breaker.is_open
    body = client.get("/api/health").json()
    assert body["status"] == "degraded"
    assert body["circuit"]["state"] == "open"


def test_health_status_degraded_when_reviewer_unhealthy():
    client, _ = _make_app()
    svc = client.app.state.review_service
    for _ in range(REVIEWER_UNHEALTHY_THRESHOLD):
        svc.health_registry.record("bad-reviewer", status="failed", error="boom")
    body = client.get("/api/health").json()
    assert body["status"] == "degraded"
    rev = next(r for r in body["reviewers"] if r["id"] == "bad-reviewer")
    assert rev["healthy"] is False
    assert rev["failure_streak"] == REVIEWER_UNHEALTHY_THRESHOLD


def test_health_status_down_when_unreachable_and_all_unhealthy():
    client, stub = _make_app(reachable=False, breaker_threshold=1)
    stub.breaker.record_failure()  # circuit open
    svc = client.app.state.review_service
    for _ in range(REVIEWER_UNHEALTHY_THRESHOLD):
        svc.health_registry.record("rev-1", status="failed")
    body = client.get("/api/health").json()
    assert body["status"] == "down"
    assert body["lm_studio_reachable"] is False
    assert any(not r["healthy"] for r in body["reviewers"])


def test_health_envelope_has_all_required_fields():
    client, _ = _make_app()
    body = client.get("/api/health").json()
    for key in (
        "status", "lm_studio_reachable", "model_loaded", "in_flight",
        "queue_depth", "max_in_flight", "saturated",
        "last_error", "last_error_at", "reviewers", "circuit",
        "trace_id", "stage",
    ):
        assert key in body, f"missing required health field {key!r}"


def test_reviewer_health_reset_endpoint():
    client, _ = _make_app()
    svc = client.app.state.review_service
    for _ in range(REVIEWER_UNHEALTHY_THRESHOLD):
        svc.health_registry.record("doomed", status="failed")
    assert svc.health_registry.is_healthy("doomed") is False

    r = client.delete("/api/reviewers/doomed/health")
    assert r.status_code == 200
    assert r.json()["ok"] is True
    assert svc.health_registry.is_healthy("doomed") is True


# ── degraded queueing ──────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_degraded_review_recovers_when_circuit_closes():
    """Stream entered while breaker is open: emits degraded REVIEW_QUEUED,
    waits, then proceeds normally once the breaker auto-clears."""
    stub = _StubClient(breaker_threshold=1, cooldown=0.05)
    stub.breaker.record_failure()
    assert stub.breaker.is_open
    svc = ReviewService(stub)
    req = ReviewRequest(
        input="x",
        reviewers=[ReviewerSpec(id="r1", model="m1")],
        timeout_seconds=2.0,
    )
    events = []
    async for ev in svc.stream(req):
        events.append(ev)
    queued = [e for e in events if e.event == "REVIEW_QUEUED"][0]
    assert queued.payload.get("degraded") is True
    assert queued.payload.get("wait_reason") == "lm_studio_unavailable"
    final = events[-1]
    assert final.event == "REVIEW_DONE"
    assert final.status == "completed"


@pytest.mark.asyncio
async def test_degraded_review_fails_with_lm_studio_down():
    """Breaker stays open past the wait window — review surfaces a structured
    REVIEW_FAILED with error_code=lm_studio_down."""
    stub = _StubClient(breaker_threshold=1, cooldown=10.0)
    stub.breaker.record_failure()
    svc = ReviewService(stub)
    req = ReviewRequest(
        input="x",
        reviewers=[ReviewerSpec(id="r1", model="m1")],
        timeout_seconds=0.1,  # shorter than the cooldown
    )
    events = []
    async for ev in svc.stream(req):
        events.append(ev)
    final = events[-1]
    assert final.event == "REVIEW_FAILED"
    assert final.payload["error_code"] == "lm_studio_down"
    assert "suggested_action" in final.payload
    assert final.payload.get("degraded") is True


@pytest.mark.asyncio
async def test_unhealthy_reviewer_skipped_in_dispatch():
    """Reviewer marked unhealthy in the registry doesn't get dispatched —
    the per-reviewer entry shows status=skipped_unhealthy."""
    stub = _StubClient()
    svc = ReviewService(stub)
    for _ in range(REVIEWER_UNHEALTHY_THRESHOLD):
        svc.health_registry.record("blacklisted", status="failed", error="bad")
    req = ReviewRequest(
        input="x",
        reviewers=[ReviewerSpec(id="blacklisted", model="m1")],
        timeout_seconds=2.0,
    )
    events = []
    async for ev in svc.stream(req):
        events.append(ev)
    # No outgoing LM calls were made.
    assert stub.calls == []
    final = events[-1]
    assert final.event == "REVIEW_FAILED"
    per = final.payload["verdict"]["per_reviewer"][0]
    assert per["status"] == "skipped_unhealthy"


@pytest.mark.asyncio
async def test_failing_reviewer_eventually_marked_unhealthy_via_stream():
    """Three back-to-back failures via stream() flip the registry."""
    failures = {"n": 0}

    async def boom():
        failures["n"] += 1
        raise LMLinkError("nope")
        yield  # pragma: no cover — make it a generator

    class _FailingStub(_StubClient):
        async def chat_stream(self, messages, model, temperature=0.7):
            failures["n"] += 1
            raise LMLinkError("nope")
            yield  # pragma: no cover

    stub = _FailingStub()
    svc = ReviewService(stub)
    req = ReviewRequest(
        input="x",
        reviewers=[ReviewerSpec(id="r1", model="m1")],
        timeout_seconds=2.0,
    )
    for _ in range(REVIEWER_UNHEALTHY_THRESHOLD):
        events = []
        async for ev in svc.stream(req):
            events.append(ev)
        assert events[-1].event == "REVIEW_FAILED"
    assert svc.health_registry.is_healthy("r1") is False


# ── structured error envelopes across non-review routes ──────────────────


def test_structured_error_envelope_on_unknown_session_404():
    client, _ = _make_app()
    r = client.get("/api/sessions/does-not-exist")
    assert r.status_code == 404
    body = r.json()
    assert body["error_code"] == "not_found"
    for key in ("message", "suggested_action", "trace_id", "stage"):
        assert key in body


def test_structured_error_envelope_on_invalid_action_400():
    client, _ = _make_app()
    r = client.post("/api/run/choose", json={"action": "bogus"})
    assert r.status_code == 400
    body = r.json()
    assert body["error_code"] == "bad_request"
    assert "Invalid action" in body["message"]


def test_structured_error_envelope_on_resume_when_idle_409():
    client, _ = _make_app()
    r = client.post("/api/run/resume", json={})
    assert r.status_code == 409
    body = r.json()
    assert body["error_code"] == "conflict"
    assert "trace_id" in body
