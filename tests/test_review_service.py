"""Tests for ReviewService — exercises the streaming/idempotency/concurrency
core directly (no HTTP). The HTTP wrapper is covered by test_review_endpoint.py.
"""
from __future__ import annotations

import asyncio
import time
from collections.abc import AsyncIterator

import pytest

from round_robin.lm_client import LMLinkError
from round_robin.resilience import CircuitBreaker, CircuitOpenError
from round_robin.review import (
    IdempotencyCache,
    ReviewEvent,
    ReviewRequest,
    ReviewService,
    ReviewerSpec,
)


# ── stub lm_client ─────────────────────────────────────────────────────────


class StubLMClient:
    """Minimal stand-in for LMLinkClient. ``responses[model]`` maps model name
    to a sequence of tokens to yield, OR a callable returning an async iterator,
    OR an exception class to raise."""

    def __init__(self, responses: dict | None = None):
        self.responses = responses or {}
        self.calls: list[dict] = []
        self._breaker = CircuitBreaker(threshold=99, cooldown_secs=0.01)

    @property
    def breaker(self) -> CircuitBreaker:
        return self._breaker

    async def chat_stream(self, messages, model: str, temperature: float = 0.7):
        self.calls.append({
            "model": model, "messages": messages, "temperature": temperature,
        })
        spec = self.responses.get(model)
        if spec is None:
            raise LMLinkError(f"unknown model {model}")
        if isinstance(spec, type) and issubclass(spec, BaseException):
            raise spec(f"forced error for {model}")
        if callable(spec):
            spec = spec()
        if isinstance(spec, AsyncIterator):
            async for tok in spec:
                yield tok
            return
        # plain list of tokens
        for tok in spec:
            await asyncio.sleep(0)  # let other tasks run
            yield tok


def _req(reviewers, *, idempotency_key: str | None = None,
         timeout: float = 5.0) -> ReviewRequest:
    return ReviewRequest(
        input="please review this",
        reviewers=reviewers,
        timeout_seconds=timeout,
        idempotency_key=idempotency_key,
    )


# ── happy paths ────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_single_reviewer_emits_full_lifecycle():
    client = StubLMClient({"m1": ["he", "ll", "o"]})
    svc = ReviewService(client)
    events: list[ReviewEvent] = []
    async for ev in svc.stream(_req([ReviewerSpec(id="r1", model="m1")])):
        events.append(ev)
    kinds = [e.event for e in events]
    assert kinds[0] == "REVIEW_QUEUED"
    assert "REVIEW_REVIEWER_STARTED" in kinds
    assert kinds.count("REVIEW_PROGRESS") == 3
    assert "REVIEW_REVIEWER_DONE" in kinds
    assert kinds[-1] == "REVIEW_DONE"
    done = events[-1]
    assert done.status == "completed"
    assert done.payload["verdict"]["per_reviewer"][0]["content"] == "hello"
    assert done.payload["total_tokens"] == 3


@pytest.mark.asyncio
async def test_two_reviewers_run_concurrently():
    """Both reviewers' first chunks should arrive before either finishes."""
    started = {"r1": False, "r2": False}

    async def slow_a():
        started["r1"] = True
        # Wait until r2 has started before yielding our last token, proving
        # they ran concurrently.
        for _ in range(20):
            if started["r2"]:
                break
            await asyncio.sleep(0.005)
        yield "a-done"

    async def slow_b():
        started["r2"] = True
        for _ in range(20):
            if started["r1"]:
                break
            await asyncio.sleep(0.005)
        yield "b-done"

    client = StubLMClient({"m_a": slow_a, "m_b": slow_b})
    svc = ReviewService(client, per_request_concurrency=4)
    events = []
    async for ev in svc.stream(_req([
        ReviewerSpec(id="r1", model="m_a"),
        ReviewerSpec(id="r2", model="m_b"),
    ])):
        events.append(ev)
    assert started["r1"] and started["r2"]
    final = events[-1]
    assert final.event == "REVIEW_DONE"
    assert final.payload["num_completed"] == 2


@pytest.mark.asyncio
async def test_event_payloads_carry_required_fields():
    client = StubLMClient({"m1": ["x", "y"]})
    svc = ReviewService(client)
    events = []
    async for ev in svc.stream(_req([ReviewerSpec(id="r1", model="m1")])):
        events.append(ev)
    for ev in events:
        assert ev.review_id.startswith("rev-")
        assert ev.trace_id  # always non-empty
        assert ev.stage == "round-robin"
        assert ev.elapsed_ms >= 0
    progress = [e for e in events if e.event == "REVIEW_PROGRESS"]
    for i, p in enumerate(progress, start=1):
        assert p.token_count_so_far == i
        assert p.reviewer_id == "r1"


# ── per-reviewer error handling ────────────────────────────────────────────


@pytest.mark.asyncio
async def test_unknown_model_marks_reviewer_failed():
    client = StubLMClient({})
    svc = ReviewService(client)
    events = []
    async for ev in svc.stream(_req([ReviewerSpec(id="r1", model="ghost")])):
        events.append(ev)
    final = events[-1]
    assert final.event == "REVIEW_FAILED"
    assert final.status == "failed"
    assert final.payload["error_code"] == "all_reviewers_failed"
    per = final.payload["verdict"]["per_reviewer"][0]
    assert per["status"] == "failed"
    assert "ghost" in per["error"]


@pytest.mark.asyncio
async def test_partial_failure_marks_overall_partial():
    client = StubLMClient({"good": ["o", "k"]})
    svc = ReviewService(client)
    events = []
    async for ev in svc.stream(_req([
        ReviewerSpec(id="ok", model="good"),
        ReviewerSpec(id="bad", model="missing"),
    ])):
        events.append(ev)
    final = events[-1]
    assert final.event == "REVIEW_DONE"
    assert final.status == "partial"
    assert final.payload["num_completed"] == 1
    assert final.payload["num_failed"] == 1


@pytest.mark.asyncio
async def test_circuit_open_surfaces_lm_studio_unavailable():
    client = StubLMClient({"m1": CircuitOpenError})
    svc = ReviewService(client)
    events = []
    async for ev in svc.stream(_req([ReviewerSpec(id="r1", model="m1")])):
        events.append(ev)
    done = [e for e in events if e.event == "REVIEW_REVIEWER_DONE"][0]
    assert done.status == "circuit_open"
    assert done.payload["error_code"] == "lm_studio_unavailable"


@pytest.mark.asyncio
async def test_per_reviewer_timeout_marks_status_timeout():
    async def slow():
        for tok in "abc":
            await asyncio.sleep(0.5)  # exceeds the per-reviewer timeout
            yield tok

    client = StubLMClient({"slow": slow})
    svc = ReviewService(client)
    events = []
    async for ev in svc.stream(_req(
        [ReviewerSpec(id="r1", model="slow")], timeout=0.05,
    )):
        events.append(ev)
    done = [e for e in events if e.event == "REVIEW_REVIEWER_DONE"][0]
    assert done.status == "timeout"
    assert done.payload["error_code"] == "reviewer_timeout"


# ── idempotency cache ──────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_idempotency_cache_hit_replays_without_lm_calls():
    client = StubLMClient({"m1": ["o", "k"]})
    svc = ReviewService(client)
    req = _req([ReviewerSpec(id="r1", model="m1")], idempotency_key="key-1")

    events_first = []
    async for ev in svc.stream(req):
        events_first.append(ev)
    first_calls = len(client.calls)
    assert first_calls == 1

    events_second = []
    async for ev in svc.stream(req):
        events_second.append(ev)
    # Cache hit replayed without invoking lm_client.
    assert len(client.calls) == first_calls
    # Replayed events match the original sequence.
    assert [e.event for e in events_second] == [e.event for e in events_first]


@pytest.mark.asyncio
async def test_idempotency_cache_expires_after_ttl():
    fake_time = {"now": 100.0}

    def clock():
        return fake_time["now"]

    client = StubLMClient({"m1": ["o", "k"]})
    svc = ReviewService(client, cache_ttl_seconds=10.0, clock=clock)
    req = _req([ReviewerSpec(id="r1", model="m1")], idempotency_key="key-2")

    async for _ in svc.stream(req):
        pass
    assert len(client.calls) == 1

    # Advance past TTL — next call must re-run.
    fake_time["now"] += 11.0
    async for _ in svc.stream(req):
        pass
    assert len(client.calls) == 2


def test_idempotency_cache_gc_drops_expired_entries():
    fake_time = {"now": 0.0}
    cache = IdempotencyCache(ttl_seconds=5.0, clock=lambda: fake_time["now"])
    cache.reserve("a")
    cache.reserve("b")
    fake_time["now"] = 6.0
    n = cache.gc()
    assert n == 2
    assert len(cache) == 0


# ── request validation ────────────────────────────────────────────────────


def test_review_request_rejects_duplicate_reviewer_ids():
    with pytest.raises(ValueError):
        ReviewRequest(
            input="x",
            reviewers=[
                ReviewerSpec(id="dup", model="m"),
                ReviewerSpec(id="dup", model="n"),
            ],
        )


def test_review_request_requires_at_least_one_reviewer():
    with pytest.raises(ValueError):
        ReviewRequest(input="x", reviewers=[])


def test_review_request_caps_reviewers_at_eight():
    with pytest.raises(ValueError):
        ReviewRequest(
            input="x",
            reviewers=[ReviewerSpec(id=f"r{i}", model="m") for i in range(9)],
        )


def test_review_request_rejects_zero_timeout():
    with pytest.raises(ValueError):
        ReviewRequest(
            input="x", reviewers=[ReviewerSpec(id="r1", model="m")],
            timeout_seconds=0.0,
        )


# ── concurrency & backpressure ─────────────────────────────────────────────


@pytest.mark.asyncio
async def test_in_flight_increments_during_stream():
    async def slow():
        for tok in "abc":
            await asyncio.sleep(0.02)
            yield tok

    client = StubLMClient({"m1": slow})
    svc = ReviewService(client)
    assert svc.in_flight == 0

    async def consume(req):
        async for _ in svc.stream(req):
            pass

    task = asyncio.create_task(consume(_req([ReviewerSpec(id="r1", model="m1")])))
    # Wait until in_flight bumps then verify; tolerate scheduler latency.
    for _ in range(50):
        await asyncio.sleep(0.005)
        if svc.in_flight == 1:
            break
    assert svc.in_flight == 1
    await task
    assert svc.in_flight == 0


@pytest.mark.asyncio
async def test_saturated_property_at_max_in_flight():
    client = StubLMClient({"m1": ["x"]})
    svc = ReviewService(client, max_in_flight=2)
    svc._in_flight = 2
    assert svc.saturated is True
    snap = svc.snapshot()
    assert snap["in_flight"] == 2
    assert snap["saturated"] is True


@pytest.mark.asyncio
async def test_concurrency_semaphore_caps_parallel_reviewers():
    """With per_request_concurrency=1, reviewers run serially even when
    multiple are requested."""
    order: list[str] = []

    def make_streamer(rid: str):
        async def gen():
            order.append(f"start-{rid}")
            yield rid
            await asyncio.sleep(0.01)
            order.append(f"end-{rid}")
        return gen

    client = StubLMClient({
        "m1": make_streamer("r1"),
        "m2": make_streamer("r2"),
    })
    svc = ReviewService(client, per_request_concurrency=1)
    async for _ in svc.stream(_req([
        ReviewerSpec(id="r1", model="m1"),
        ReviewerSpec(id="r2", model="m2"),
    ])):
        pass
    # serial: start-r1 → end-r1 → start-r2 → end-r2 (or r2 first if scheduler
    # picked it; either way they don't interleave starts).
    starts = [o for o in order if o.startswith("start-")]
    ends = [o for o in order if o.startswith("end-")]
    # Each reviewer's end must come before the other reviewer's start.
    assert order.index(ends[0]) < order.index(starts[1])


# ── trace_id propagation ──────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_trace_id_propagates_to_outbound_lm_calls():
    """A bound trace_id at the time of stream() invocation must appear on the
    events emitted, AND must be set in the contextvar during chat_stream."""
    from round_robin.tracing import use_trace_id, get_trace_id

    captured: list[str | None] = []

    async def gen():
        captured.append(get_trace_id())
        yield "ok"

    client = StubLMClient({"m1": gen})
    svc = ReviewService(client)
    with use_trace_id("trace-pinned"):
        events = []
        async for ev in svc.stream(_req([ReviewerSpec(id="r1", model="m1")])):
            events.append(ev)
    assert captured == ["trace-pinned"]
    assert all(ev.trace_id == "trace-pinned" for ev in events)
