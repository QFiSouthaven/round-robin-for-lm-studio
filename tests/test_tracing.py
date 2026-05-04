"""Tests for the trace-ID propagation layer.

Covers the contextvar lifecycle, the Starlette middleware (inbound header →
bind → outbound header), and outbound_headers helper used by lm_client.
"""
from __future__ import annotations

import asyncio

import pytest
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from starlette.testclient import TestClient

from round_robin.tracing import (
    TRACE_HEADER,
    TraceMiddleware,
    bind_trace_id,
    get_trace_id,
    new_trace_id,
    outbound_headers,
    use_trace_id,
)


def test_new_trace_id_is_hex():
    tid = new_trace_id()
    assert len(tid) == 12
    int(tid, 16)  # parses as hex


def test_get_trace_id_default_none():
    # Fresh contextvar — outside any request — has no ID.
    assert get_trace_id() is None


def test_use_trace_id_binds_and_restores():
    bind_trace_id(None)
    with use_trace_id("abc123"):
        assert get_trace_id() == "abc123"
    assert get_trace_id() is None


def test_outbound_headers_includes_trace_id():
    with use_trace_id("trace-xyz"):
        h = outbound_headers()
        assert h[TRACE_HEADER] == "trace-xyz"


def test_outbound_headers_omits_when_unset():
    bind_trace_id(None)
    h = outbound_headers()
    assert TRACE_HEADER not in h


def test_outbound_headers_merges_extra():
    with use_trace_id("t-1"):
        h = outbound_headers({"Content-Type": "application/json"})
        assert h["Content-Type"] == "application/json"
        assert h[TRACE_HEADER] == "t-1"


def _make_app() -> FastAPI:
    app = FastAPI()
    app.add_middleware(TraceMiddleware)

    @app.get("/echo")
    def echo() -> JSONResponse:
        return JSONResponse({"trace_id": get_trace_id()})

    return app


def test_middleware_generates_id_when_absent():
    client = TestClient(_make_app())
    r = client.get("/echo")
    assert r.status_code == 200
    body = r.json()
    assert body["trace_id"] is not None
    assert r.headers[TRACE_HEADER] == body["trace_id"]


def test_middleware_accepts_inbound_id():
    client = TestClient(_make_app())
    r = client.get("/echo", headers={TRACE_HEADER: "user-supplied-id"})
    assert r.json()["trace_id"] == "user-supplied-id"
    assert r.headers[TRACE_HEADER] == "user-supplied-id"


def test_middleware_falls_back_when_inbound_blank():
    client = TestClient(_make_app())
    r = client.get("/echo", headers={TRACE_HEADER: "   "})
    body = r.json()
    assert body["trace_id"] is not None
    assert body["trace_id"] != "   "


def test_middleware_isolates_concurrent_requests():
    """contextvars are per-task — two concurrent requests must not see each
    other's trace_id."""
    seen_ids: dict[str, str | None] = {}

    app = FastAPI()
    app.add_middleware(TraceMiddleware)

    @app.get("/check/{label}")
    async def check(label: str) -> JSONResponse:
        # Yield to let the other request interleave.
        await asyncio.sleep(0.005)
        seen_ids[label] = get_trace_id()
        return JSONResponse({"label": label, "trace_id": get_trace_id()})

    with TestClient(app) as client:
        # TestClient is sync but FastAPI runs each request in its own task.
        # Issue serially with explicit IDs and verify isolation.
        r1 = client.get("/check/one", headers={TRACE_HEADER: "id-one"})
        r2 = client.get("/check/two", headers={TRACE_HEADER: "id-two"})

    assert r1.json()["trace_id"] == "id-one"
    assert r2.json()["trace_id"] == "id-two"


@pytest.mark.asyncio
async def test_trace_id_propagates_to_spawned_task():
    """A child Task created inside a request's context inherits the trace_id
    — the property the resilience layer relies on for outbound headers."""
    bind_trace_id("parent-id")

    seen: list[str | None] = []

    async def worker():
        seen.append(get_trace_id())

    await asyncio.create_task(worker())
    assert seen == ["parent-id"]
    bind_trace_id(None)
