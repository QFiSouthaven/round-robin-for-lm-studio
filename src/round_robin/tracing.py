"""Correlation IDs (a.k.a. trace IDs) propagated via contextvars.

Every inbound request gets a trace ID — read from the ``X-Trace-Id`` header if
the caller supplied one, generated otherwise. The ID rides through async tasks
via a contextvar so log lines, error events, outbound HTTP calls, and SSE
payloads can all stamp it without threading the value through every signature.

Public surface:

* :func:`new_trace_id`           — fresh hex-12 ID
* :func:`get_trace_id`           — current ID or ``None``
* :func:`bind_trace_id`          — set ID for the current async task
* :func:`use_trace_id`           — context-manager that binds + restores
* :class:`TraceMiddleware`       — Starlette/FastAPI middleware: reads/sets
                                   X-Trace-Id, mirrors it on responses
* :func:`outbound_headers`       — dict to splat into outbound HTTP requests
* :func:`configure_structlog`    — once-per-process structlog setup with
                                   automatic trace_id binding

Why contextvars: asyncio.Task copies the context at creation time, so a trace
ID bound on the outer request is visible inside any task spawned from it
without additional plumbing. Nothing parallel-safe is shared.
"""
from __future__ import annotations

import logging
import secrets
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from typing import Any

import structlog
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import Response
from starlette.types import ASGIApp

TRACE_HEADER = "X-Trace-Id"

_trace_id: ContextVar[str | None] = ContextVar("round_robin_trace_id", default=None)


def new_trace_id() -> str:
    return secrets.token_hex(6)


def get_trace_id() -> str | None:
    return _trace_id.get()


def bind_trace_id(trace_id: str | None) -> Any:
    """Set the trace ID for the current async context. Returns the token so
    the caller can ``_trace_id.reset(token)`` if they need precise restore."""
    return _trace_id.set(trace_id)


@contextmanager
def use_trace_id(trace_id: str | None) -> Iterator[str | None]:
    """Bind ``trace_id`` for the duration of the ``with`` block, then restore."""
    token = _trace_id.set(trace_id)
    try:
        yield trace_id
    finally:
        _trace_id.reset(token)


def outbound_headers(extra: dict[str, str] | None = None) -> dict[str, str]:
    """Return headers to attach to outbound HTTP calls — currently just the
    trace ID, if any. Callers merge ``extra`` for content-type etc."""
    headers: dict[str, str] = {}
    tid = get_trace_id()
    if tid:
        headers[TRACE_HEADER] = tid
    if extra:
        headers.update(extra)
    return headers


def _add_trace_id(_logger: Any, _name: str, event_dict: dict[str, Any]) -> dict[str, Any]:
    """structlog processor: stamp every log event with the active trace_id."""
    tid = get_trace_id()
    if tid and "trace_id" not in event_dict:
        event_dict["trace_id"] = tid
    return event_dict


_structlog_configured = False


def configure_structlog(level: int = logging.INFO) -> None:
    """Idempotent structlog configuration. Safe to call multiple times.

    Routes records through stdlib logging at the chosen level so existing
    logging handlers (uvicorn's, the test runner's) keep working."""
    global _structlog_configured
    if _structlog_configured:
        return
    structlog.configure(
        processors=[
            structlog.contextvars.merge_contextvars,
            _add_trace_id,
            structlog.processors.add_log_level,
            structlog.processors.TimeStamper(fmt="iso", utc=True),
            structlog.processors.StackInfoRenderer(),
            structlog.processors.format_exc_info,
            structlog.processors.JSONRenderer(sort_keys=True),
        ],
        wrapper_class=structlog.make_filtering_bound_logger(level),
        context_class=dict,
        logger_factory=structlog.stdlib.LoggerFactory(),
        cache_logger_on_first_use=True,
    )
    _structlog_configured = True


class TraceMiddleware(BaseHTTPMiddleware):
    """Starlette middleware: read X-Trace-Id from inbound requests (or mint one),
    bind it for the request's async context, and mirror it on the response."""

    def __init__(self, app: ASGIApp) -> None:
        super().__init__(app)

    async def dispatch(self, request: Request, call_next: Any) -> Response:
        incoming = request.headers.get(TRACE_HEADER) or request.headers.get(TRACE_HEADER.lower())
        trace_id = incoming.strip() if incoming and incoming.strip() else new_trace_id()
        token = _trace_id.set(trace_id)
        try:
            response = await call_next(request)
        finally:
            _trace_id.reset(token)
        # Surface the trace ID on the response so callers (Studio dashboard,
        # the prompt-enhancer pipeline) can correlate without re-reading the
        # request.
        response.headers[TRACE_HEADER] = trace_id
        return response


__all__ = [
    "TRACE_HEADER",
    "TraceMiddleware",
    "bind_trace_id",
    "configure_structlog",
    "get_trace_id",
    "new_trace_id",
    "outbound_headers",
    "use_trace_id",
]
