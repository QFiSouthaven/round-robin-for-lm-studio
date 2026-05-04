"""Tests for the retry + circuit-breaker layer.

These exercise resilience.py directly via lightweight stub objects so the
behavior is independent of httpx specifics. Integration with lm_client is
covered separately in test_lm_client_resilience.py.
"""
from __future__ import annotations

import asyncio
import time
from typing import Any

import httpx
import pytest

from round_robin.resilience import (
    CircuitBreaker,
    CircuitOpenError,
    is_retryable,
    reset_session_stats,
    get_session_stats,
    with_retry,
    with_stream_retry,
)


# ── helpers ─────────────────────────────────────────────────────────────────


class _Stub:
    """Object with a breaker + per-instance retry overrides — mimics LMLinkClient
    enough to exercise the decorators."""

    def __init__(self, *, max_retries: int = 3, base_delay: float = 0.0,
                 max_delay: float = 0.0, breaker_threshold: int = 3,
                 cooldown: float = 0.05) -> None:
        self._breaker = CircuitBreaker(threshold=breaker_threshold, cooldown_secs=cooldown)
        self._retry_max = max_retries
        self._retry_base_delay = base_delay
        self._retry_max_delay = max_delay
        self._retry_jitter = 0.0
        self.calls = 0


def _http_status_error(code: int, *, retry_after: str | None = None) -> httpx.HTTPStatusError:
    headers = {"retry-after": retry_after} if retry_after else {}
    request = httpx.Request("GET", "http://localhost/x")
    response = httpx.Response(code, headers=headers, request=request)
    return httpx.HTTPStatusError("boom", request=request, response=response)


# ── retryability classification ────────────────────────────────────────────


def test_is_retryable_connect_error():
    assert is_retryable(httpx.ConnectError("boom"))


def test_is_retryable_5xx():
    assert is_retryable(_http_status_error(503))


def test_is_retryable_429():
    assert is_retryable(_http_status_error(429))


def test_is_retryable_4xx_no():
    assert not is_retryable(_http_status_error(400))
    assert not is_retryable(_http_status_error(404))


def test_is_retryable_unrelated_no():
    assert not is_retryable(ValueError("nope"))


# ── circuit breaker mechanics ──────────────────────────────────────────────


def test_circuit_breaker_starts_closed():
    cb = CircuitBreaker(threshold=2, cooldown_secs=1.0)
    assert cb.state == "closed"
    assert not cb.is_open


def test_circuit_breaker_opens_after_threshold():
    cb = CircuitBreaker(threshold=2, cooldown_secs=1.0)
    cb.record_failure()
    assert cb.state == "closed"
    cb.record_failure()
    assert cb.state == "open"
    assert cb.is_open


def test_circuit_breaker_resets_on_success():
    cb = CircuitBreaker(threshold=2, cooldown_secs=1.0)
    cb.record_failure()
    cb.record_success()
    assert cb.consecutive_failures == 0


def test_circuit_breaker_auto_half_opens_after_cooldown():
    cb = CircuitBreaker(threshold=1, cooldown_secs=0.01)
    cb.record_failure()
    assert cb.is_open
    time.sleep(0.02)
    # is_open auto-transitions to half_open and unsets opened_at
    assert not cb.is_open
    assert cb.state == "closed"  # post-auto-clear


def test_circuit_breaker_listener_fires_on_open():
    cb = CircuitBreaker(threshold=1, cooldown_secs=1.0)
    events: list[tuple[str, dict[str, Any]]] = []
    cb.add_listener(lambda kind, payload: events.append((kind, payload)))
    cb.record_failure()
    assert any(e[0] == "circuit_opened" for e in events)


def test_circuit_breaker_snapshot_shape():
    cb = CircuitBreaker(threshold=3, cooldown_secs=30.0, name="lm_studio")
    snap = cb.snapshot()
    assert snap["name"] == "lm_studio"
    assert snap["state"] == "closed"
    assert snap["threshold"] == 3
    assert snap["cooldown_secs"] == 30.0


# ── with_retry ─────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_with_retry_succeeds_after_transient_failure():
    reset_session_stats()
    stub = _Stub(max_retries=3, breaker_threshold=10)

    @with_retry(max_retries=3, base_delay=0.0, max_delay=0.0)
    async def call(self):
        self.calls += 1
        if self.calls < 3:
            raise httpx.ConnectError("boom")
        return "ok"

    out = await call(stub)
    assert out == "ok"
    assert stub.calls == 3
    stats = get_session_stats()
    assert stats["retries"] == 2
    assert stats["recoveries"] == 1
    assert stats["failures"] == 0


@pytest.mark.asyncio
async def test_with_retry_exhausts_then_raises():
    reset_session_stats()
    stub = _Stub(max_retries=2, breaker_threshold=10)

    @with_retry(max_retries=2, base_delay=0.0, max_delay=0.0)
    async def call(self):
        self.calls += 1
        raise httpx.ConnectError("never")

    with pytest.raises(httpx.ConnectError):
        await call(stub)
    assert stub.calls == 3  # initial + 2 retries
    assert get_session_stats()["failures"] == 1


@pytest.mark.asyncio
async def test_with_retry_does_not_retry_4xx():
    reset_session_stats()
    stub = _Stub(max_retries=3)

    @with_retry(max_retries=3, base_delay=0.0)
    async def call(self):
        self.calls += 1
        raise _http_status_error(400)

    with pytest.raises(httpx.HTTPStatusError):
        await call(stub)
    assert stub.calls == 1


@pytest.mark.asyncio
async def test_with_retry_honors_retry_after_header(monkeypatch):
    reset_session_stats()
    sleeps: list[float] = []
    stub = _Stub(max_retries=2)

    async def fake_sleep(s: float) -> None:
        sleeps.append(s)

    monkeypatch.setattr(asyncio, "sleep", fake_sleep)

    @with_retry(max_retries=2, base_delay=10.0, max_delay=20.0)
    async def call(self):
        self.calls += 1
        if self.calls == 1:
            raise _http_status_error(429, retry_after="1.5")
        return "ok"

    out = await call(stub)
    assert out == "ok"
    assert sleeps == [1.5]  # honored Retry-After, not exponential backoff


@pytest.mark.asyncio
async def test_with_retry_circuit_opens_then_fast_fails():
    reset_session_stats()
    stub = _Stub(max_retries=0, breaker_threshold=2, cooldown=10.0)

    @with_retry(max_retries=0, base_delay=0.0)
    async def call(self):
        self.calls += 1
        raise httpx.ConnectError("nope")

    # First two calls fail and bump consecutive_failures.
    with pytest.raises(httpx.ConnectError):
        await call(stub)
    with pytest.raises(httpx.ConnectError):
        await call(stub)
    assert stub._breaker.is_open
    # Third call fast-fails without invoking the wrapped function.
    with pytest.raises(CircuitOpenError):
        await call(stub)
    assert stub.calls == 2  # third never executed


@pytest.mark.asyncio
async def test_with_retry_treats_empty_string_as_failure_when_configured():
    reset_session_stats()
    stub = _Stub(max_retries=2)

    @with_retry(max_retries=2, base_delay=0.0, treat_empty_as_failure=True)
    async def call(self):
        self.calls += 1
        return "" if self.calls < 2 else "answer"

    out = await call(stub)
    assert out == "answer"
    assert stub.calls == 2


# ── with_stream_retry ──────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_with_stream_retry_recovers_during_setup():
    reset_session_stats()
    stub = _Stub(max_retries=2)

    @with_stream_retry(max_retries=2, base_delay=0.0)
    async def streamer(self):
        self.calls += 1
        if self.calls == 1:
            raise httpx.ConnectError("setup failed")
        for chunk in ("a", "b", "c"):
            yield chunk

    chunks = [c async for c in streamer(stub)]
    assert chunks == ["a", "b", "c"]
    assert stub.calls == 2


@pytest.mark.asyncio
async def test_with_stream_retry_propagates_mid_stream_error():
    """Once the first chunk has yielded, errors propagate — we cannot replay
    a partially-consumed stream."""
    reset_session_stats()
    stub = _Stub(max_retries=5)

    @with_stream_retry(max_retries=5, base_delay=0.0)
    async def streamer(self):
        self.calls += 1
        yield "first"
        raise httpx.ReadTimeout("after first chunk")

    chunks: list[str] = []
    with pytest.raises(httpx.ReadTimeout):
        async for c in streamer(stub):
            chunks.append(c)
    assert chunks == ["first"]
    assert stub.calls == 1  # no retry attempted post-yield


@pytest.mark.asyncio
async def test_with_stream_retry_circuit_open_fast_fails():
    reset_session_stats()
    stub = _Stub(max_retries=0, breaker_threshold=1, cooldown=10.0)
    stub._breaker.record_failure()  # force open

    @with_stream_retry(max_retries=0, base_delay=0.0)
    async def streamer(self):
        self.calls += 1
        yield "should not yield"

    with pytest.raises(CircuitOpenError):
        async for _ in streamer(stub):
            pass
    assert stub.calls == 0
