"""End-to-end integration of lm_client with resilience + tracing.

Wiring tests:
  * outbound X-Trace-Id header is included on every request when bound
  * a flaky transport (fail twice, then succeed) is recovered transparently
  * 4xx surfaces immediately as LMLinkError without retries
  * circuit breaker opens after enough failures and subsequent calls fast-fail
"""
from __future__ import annotations

import httpx
import pytest

from round_robin.lm_client import LMLinkClient, LMLinkError
from round_robin.resilience import CircuitOpenError, reset_session_stats
from round_robin.tracing import TRACE_HEADER, use_trace_id


def _make_client(handler) -> LMLinkClient:
    transport = httpx.MockTransport(handler)
    client = LMLinkClient(max_retries=2, base_delay=0.0, max_delay=0.0)
    client._client = httpx.AsyncClient(
        base_url=client.base_url, transport=transport, http2=False,
    )
    client._retry_jitter = 0.0
    return client


@pytest.mark.asyncio
async def test_outbound_trace_id_attached_to_chat():
    captured: list[str | None] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(request.headers.get(TRACE_HEADER))
        return httpx.Response(200, json={
            "choices": [{"message": {"content": "ok"}, "finish_reason": "stop"}]
        })

    client = _make_client(handler)
    try:
        with use_trace_id("trace-from-test"):
            await client.chat([{"role": "user", "content": "x"}], model="m")
    finally:
        await client.aclose()
    assert captured == ["trace-from-test"]


@pytest.mark.asyncio
async def test_outbound_trace_id_omitted_when_unbound():
    captured: list[str | None] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(request.headers.get(TRACE_HEADER))
        return httpx.Response(200, json={"data": []})

    client = _make_client(handler)
    try:
        await client.models()
    finally:
        await client.aclose()
    assert captured == [None]


@pytest.mark.asyncio
async def test_chat_recovers_from_transient_5xx():
    reset_session_stats()
    counter = {"n": 0}

    def handler(_: httpx.Request) -> httpx.Response:
        counter["n"] += 1
        if counter["n"] < 3:
            return httpx.Response(503, json={"error": "warming up"})
        return httpx.Response(200, json={
            "choices": [{"message": {"content": "ready"}, "finish_reason": "stop"}]
        })

    client = _make_client(handler)
    try:
        out = await client.chat([{"role": "user", "content": "x"}], model="m")
    finally:
        await client.aclose()
    assert out == "ready"
    assert counter["n"] == 3


@pytest.mark.asyncio
async def test_chat_4xx_does_not_retry():
    counter = {"n": 0}

    def handler(_: httpx.Request) -> httpx.Response:
        counter["n"] += 1
        return httpx.Response(404, json={"error": "model not found"})

    client = _make_client(handler)
    try:
        with pytest.raises(LMLinkError) as ei:
            await client.chat([{"role": "user", "content": "x"}], model="missing")
    finally:
        await client.aclose()
    assert "404" in str(ei.value)
    assert counter["n"] == 1  # no retries on 4xx


@pytest.mark.asyncio
async def test_repeated_failures_open_breaker_then_fast_fail():
    """After threshold failures, the breaker opens and subsequent calls raise
    CircuitOpenError without invoking the transport."""
    reset_session_stats()
    counter = {"n": 0}

    def handler(_: httpx.Request) -> httpx.Response:
        counter["n"] += 1
        return httpx.Response(503, json={"error": "down"})

    client = LMLinkClient(
        max_retries=0, base_delay=0.0, max_delay=0.0,
        breaker_threshold=2, breaker_cooldown_secs=10.0,
    )
    transport = httpx.MockTransport(handler)
    client._client = httpx.AsyncClient(
        base_url=client.base_url, transport=transport, http2=False,
    )
    client._retry_jitter = 0.0
    try:
        # 1st: fails, breaker.consecutive_failures=1
        with pytest.raises(LMLinkError):
            await client.chat([{"role": "user", "content": "x"}], model="m")
        # 2nd: fails, breaker opens
        with pytest.raises(LMLinkError):
            await client.chat([{"role": "user", "content": "x"}], model="m")
        assert client.breaker.is_open
        # 3rd: fast-fails — transport NOT called
        before = counter["n"]
        with pytest.raises(CircuitOpenError):
            await client.chat([{"role": "user", "content": "x"}], model="m")
        assert counter["n"] == before
    finally:
        await client.aclose()


@pytest.mark.asyncio
async def test_health_returns_false_when_breaker_open():
    """health() must short-circuit when the breaker is open — no transport call."""
    counter = {"n": 0}

    def handler(_: httpx.Request) -> httpx.Response:
        counter["n"] += 1
        return httpx.Response(200, json={"data": []})

    client = _make_client(handler)
    try:
        # Force breaker open without going through retries.
        client.breaker.record_failure()
        client.breaker.record_failure()
        client.breaker.record_failure()
        assert client.breaker.is_open
        ok = await client.health()
    finally:
        await client.aclose()
    assert ok is False
    assert counter["n"] == 0  # transport never invoked


@pytest.mark.asyncio
async def test_chat_stream_recovers_from_transient_setup_failure():
    """Connection-class error during stream setup retries; once the stream
    has yielded its first chunk, errors propagate."""
    counter = {"n": 0}
    sse = (
        b'data: {"choices":[{"delta":{"content":"hello"}}]}\n\n'
        b'data: [DONE]\n\n'
    )

    def handler(_: httpx.Request) -> httpx.Response:
        counter["n"] += 1
        if counter["n"] == 1:
            raise httpx.ConnectError("first attempt fails")
        return httpx.Response(
            200, content=sse,
            headers={"content-type": "text/event-stream"},
        )

    client = _make_client(handler)
    try:
        chunks = [
            t async for t in client.chat_stream(
                [{"role": "user", "content": "x"}], model="m",
            )
        ]
    finally:
        await client.aclose()
    assert chunks == ["hello"]
    assert counter["n"] == 2
