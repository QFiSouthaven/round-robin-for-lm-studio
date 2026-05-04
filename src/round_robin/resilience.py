"""Resilience layer: retry-with-backoff + circuit breaker + structured logs.

Mirrors the prompt-enhancer pattern (sister project at ``APL/prompt-enhancer``)
so the two stages of the pipeline behave identically when LM Studio flaps.

Design notes:

* Exponential backoff with ±jitter to avoid thundering herd.
* Per-call retryability classification — connection errors and 5xx/429 retry,
  4xx surfaces immediately so callers don't waste cycles on a malformed model
  name.
* ``Retry-After`` honored on 429.
* Circuit breaker: after ``threshold`` consecutive failures (post-retry), the
  breaker enters OPEN state for ``cooldown_secs``. While OPEN, every call
  fast-fails with :class:`CircuitOpenError`. The first success after cooldown
  closes the circuit.
* Streaming retry: setup-only. Once the first chunk has yielded we cannot
  replay a partially-consumed SSE stream, so errors surface to the caller.
* Every retry / failure / recovery emits a structlog event with the active
  trace_id so the Studio dashboard can render a per-call timeline.

Public surface:

* :class:`CircuitBreaker`         — per-instance breaker state
* :class:`CircuitOpenError`       — raised on fast-fail
* :func:`is_retryable`            — classification helper (exposed for tests)
* :func:`with_retry`              — decorator for async non-streaming calls
* :func:`with_stream_retry`       — decorator for async-generator calls
* :func:`get_session_stats`       — module-scoped retry/failure/recovery counters
* :func:`reset_session_stats`     — zero counters (tests + UI 'New session')
"""
from __future__ import annotations

import asyncio
import functools
import random
import time
from collections.abc import AsyncIterator, Callable
from typing import Any, TypeVar

import httpx
import structlog

from .tracing import get_trace_id

logger = structlog.get_logger("round_robin.resilience")

# Module-scoped counters. The dashboard reads these via :func:`get_session_stats`.
_session_stats: dict[str, int] = {"retries": 0, "failures": 0, "recoveries": 0}


def get_session_stats() -> dict[str, int]:
    return dict(_session_stats)


def reset_session_stats() -> None:
    _session_stats["retries"] = 0
    _session_stats["failures"] = 0
    _session_stats["recoveries"] = 0


class CircuitOpenError(RuntimeError):
    """Circuit breaker is OPEN — fast-fail without invoking the wrapped call.

    The message is plain English so a no-coder dashboard can render it directly
    instead of inferring meaning from a stack trace.
    """


class CircuitBreaker:
    """Per-instance circuit breaker.

    Attach as ``self._breaker`` on any object whose async methods are wrapped by
    :func:`with_retry` or :func:`with_stream_retry`. The wrappers find it via
    ``getattr(self, "_breaker", None)``.
    """

    def __init__(
        self,
        *,
        threshold: int = 3,
        cooldown_secs: float = 30.0,
        name: str = "lm_studio",
    ) -> None:
        self.threshold = threshold
        self.cooldown_secs = cooldown_secs
        self.name = name
        self.consecutive_failures = 0
        self.opened_at: float | None = None
        self._listeners: list[Callable[[str, dict[str, Any]], None]] = []

    @property
    def is_open(self) -> bool:
        if self.opened_at is None:
            return False
        if time.monotonic() - self.opened_at > self.cooldown_secs:
            # Auto-close after cooldown; next call is the half-open probe.
            self.opened_at = None
            self._fire("circuit_half_open", {"name": self.name})
            return False
        return True

    @property
    def state(self) -> str:
        if self.opened_at is None:
            return "closed"
        if time.monotonic() - self.opened_at > self.cooldown_secs:
            return "half_open"
        return "open"

    def record_success(self) -> None:
        was_open = self.opened_at is not None
        self.consecutive_failures = 0
        self.opened_at = None
        if was_open:
            self._fire("circuit_closed", {"name": self.name})

    def record_failure(self) -> None:
        self.consecutive_failures += 1
        if self.consecutive_failures >= self.threshold and self.opened_at is None:
            self.opened_at = time.monotonic()
            self._fire(
                "circuit_opened",
                {
                    "name": self.name,
                    "cooldown_secs": self.cooldown_secs,
                    "consecutive_failures": self.consecutive_failures,
                },
            )

    def snapshot(self) -> dict[str, Any]:
        """Plain-English state for the dashboard."""
        return {
            "name": self.name,
            "state": self.state,
            "consecutive_failures": self.consecutive_failures,
            "threshold": self.threshold,
            "cooldown_secs": self.cooldown_secs,
            "opened_at": self.opened_at,
        }

    def add_listener(self, fn: Callable[[str, dict[str, Any]], None]) -> None:
        """Register a callback fired on circuit state transitions.

        The callback receives ``(event_kind, payload)`` where ``event_kind`` is
        one of ``circuit_opened``, ``circuit_closed``, ``circuit_half_open``.
        Listeners are called synchronously inside the breaker's state mutation,
        so they MUST be cheap and non-blocking — typically a queue.put_nowait."""
        self._listeners.append(fn)

    def _fire(self, kind: str, payload: dict[str, Any]) -> None:
        for fn in self._listeners:
            try:
                fn(kind, payload)
            except Exception:  # never let a listener break the breaker
                logger.exception("circuit_listener_error", kind=kind)


# ── retryability classification ─────────────────────────────────────────────


_RETRYABLE_HTTPX = (
    httpx.ConnectError,
    httpx.ConnectTimeout,
    httpx.ReadTimeout,
    httpx.WriteTimeout,
    httpx.PoolTimeout,
    httpx.RemoteProtocolError,
)


def is_retryable(exc: BaseException) -> bool:
    """Decide whether an exception should trigger a retry."""
    if isinstance(exc, _RETRYABLE_HTTPX):
        return True
    if isinstance(exc, httpx.HTTPStatusError):
        code = exc.response.status_code
        return code == 429 or code >= 500
    return False


def _retry_after_seconds(exc: BaseException) -> float | None:
    """Honor a ``Retry-After`` header on 429 responses if present."""
    if isinstance(exc, httpx.HTTPStatusError) and exc.response.status_code == 429:
        ra = exc.response.headers.get("retry-after")
        if ra:
            try:
                return max(0.0, float(ra))
            except ValueError:
                return None
    return None


def _backoff_delay(attempt: int, base: float, ceiling: float, jitter: float) -> float:
    """Exponential backoff with ±jitter%, capped at ``ceiling``."""
    raw = min(base * (2 ** (attempt - 1)), ceiling)
    return max(0.0, raw * (1 + random.uniform(-jitter, jitter)))


# ── decorators ──────────────────────────────────────────────────────────────

T = TypeVar("T")


def _resolve(self: Any, attr: str, fallback: Any) -> Any:
    """Look up a retry-config override on the instance, else fall back."""
    val = getattr(self, attr, None)
    return val if val is not None else fallback


def with_retry(
    *,
    max_retries: int = 3,
    base_delay: float = 0.5,
    max_delay: float = 8.0,
    jitter: float = 0.25,
    treat_empty_as_failure: bool = False,
    op_name: str | None = None,
) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
    """Decorator for async methods returning a single value (string, dict, etc.).

    Retries on transient connection errors, 5xx, 429 (with Retry-After honored).

    When ``treat_empty_as_failure`` is True and the result is an empty/whitespace
    string, the call retries — guards against reasoning models occasionally
    returning empty content.

    The decorator's keyword arguments are *defaults*. The wrapped instance can
    override them by setting ``_retry_max``, ``_retry_base_delay``,
    ``_retry_max_delay``, ``_retry_jitter`` — useful for tests that need to
    disable retries entirely (``_retry_max=0``).
    """

    def decorate(fn: Callable[..., Any]) -> Callable[..., Any]:
        op = op_name or fn.__name__

        @functools.wraps(fn)
        async def wrapped(self: Any, *args: Any, **kwargs: Any) -> Any:
            mr = _resolve(self, "_retry_max", max_retries)
            bd = _resolve(self, "_retry_base_delay", base_delay)
            md = _resolve(self, "_retry_max_delay", max_delay)
            jt = _resolve(self, "_retry_jitter", jitter)
            breaker: CircuitBreaker | None = getattr(self, "_breaker", None)
            if breaker is not None and breaker.is_open:
                _session_stats["failures"] += 1
                logger.warning(
                    "circuit_fast_fail",
                    op=op,
                    breaker=breaker.name,
                    trace_id=get_trace_id(),
                )
                raise CircuitOpenError(
                    f"{breaker.name} is temporarily unavailable; cooling down "
                    f"for up to {breaker.cooldown_secs:.0f}s"
                )

            attempt = 0
            while True:
                attempt += 1
                try:
                    result = await fn(self, *args, **kwargs)
                except Exception as exc:
                    retryable = is_retryable(exc)
                    if not retryable or attempt > mr:
                        if breaker is not None:
                            breaker.record_failure()
                        _session_stats["failures"] += 1
                        logger.error(
                            "call_failed",
                            op=op,
                            attempt=attempt,
                            error=repr(exc),
                            exhausted=retryable and attempt > max_retries,
                            trace_id=get_trace_id(),
                        )
                        raise
                    delay = (
                        _retry_after_seconds(exc)
                        or _backoff_delay(attempt, bd, md, jt)
                    )
                    _session_stats["retries"] += 1
                    logger.info(
                        "call_retry",
                        op=op,
                        attempt=attempt,
                        delay=delay,
                        error=repr(exc),
                        trace_id=get_trace_id(),
                    )
                    await asyncio.sleep(delay)
                    continue

                if (
                    treat_empty_as_failure
                    and isinstance(result, str)
                    and not result.strip()
                ):
                    if attempt > mr:
                        if breaker is not None:
                            breaker.record_failure()
                        _session_stats["failures"] += 1
                        logger.warning(
                            "call_failed_empty",
                            op=op,
                            attempt=attempt,
                            trace_id=get_trace_id(),
                        )
                        return result
                    delay = _backoff_delay(attempt, bd, md, jt)
                    _session_stats["retries"] += 1
                    logger.info(
                        "call_retry_empty",
                        op=op,
                        attempt=attempt,
                        delay=delay,
                        trace_id=get_trace_id(),
                    )
                    await asyncio.sleep(delay)
                    continue

                if attempt > 1:
                    _session_stats["recoveries"] += 1
                    logger.info(
                        "call_recovered",
                        op=op,
                        attempt=attempt,
                        trace_id=get_trace_id(),
                    )
                if breaker is not None:
                    breaker.record_success()
                return result

        return wrapped

    return decorate


def with_stream_retry(
    *,
    max_retries: int = 3,
    base_delay: float = 0.5,
    max_delay: float = 8.0,
    jitter: float = 0.25,
    op_name: str | None = None,
) -> Callable[[Callable[..., AsyncIterator[Any]]], Callable[..., AsyncIterator[Any]]]:
    """Decorator for async-generator methods.

    Retries the connection / first-chunk setup ONLY. Once the first chunk has
    yielded, errors propagate — partial streams cannot be replayed.
    """

    def decorate(
        fn: Callable[..., AsyncIterator[Any]],
    ) -> Callable[..., AsyncIterator[Any]]:
        op = op_name or fn.__name__

        @functools.wraps(fn)
        async def wrapped(self: Any, *args: Any, **kwargs: Any) -> AsyncIterator[Any]:
            mr = _resolve(self, "_retry_max", max_retries)
            bd = _resolve(self, "_retry_base_delay", base_delay)
            md = _resolve(self, "_retry_max_delay", max_delay)
            jt = _resolve(self, "_retry_jitter", jitter)
            breaker: CircuitBreaker | None = getattr(self, "_breaker", None)
            if breaker is not None and breaker.is_open:
                _session_stats["failures"] += 1
                logger.warning(
                    "circuit_fast_fail_stream",
                    op=op,
                    breaker=breaker.name,
                    trace_id=get_trace_id(),
                )
                raise CircuitOpenError(
                    f"{breaker.name} is temporarily unavailable; cooling down "
                    f"for up to {breaker.cooldown_secs:.0f}s"
                )

            attempt = 0
            while True:
                attempt += 1
                gen = fn(self, *args, **kwargs)
                try:
                    first = await gen.__anext__()
                except StopAsyncIteration:
                    if attempt > mr:
                        if breaker is not None:
                            breaker.record_failure()
                        _session_stats["failures"] += 1
                        logger.warning(
                            "stream_failed_empty",
                            op=op,
                            attempt=attempt,
                            trace_id=get_trace_id(),
                        )
                        return
                    delay = _backoff_delay(attempt, bd, md, jt)
                    _session_stats["retries"] += 1
                    logger.info(
                        "stream_retry_empty",
                        op=op,
                        attempt=attempt,
                        delay=delay,
                        trace_id=get_trace_id(),
                    )
                    await asyncio.sleep(delay)
                    continue
                except Exception as exc:
                    retryable = is_retryable(exc)
                    if not retryable or attempt > mr:
                        if breaker is not None:
                            breaker.record_failure()
                        _session_stats["failures"] += 1
                        logger.error(
                            "stream_failed",
                            op=op,
                            attempt=attempt,
                            error=repr(exc),
                            exhausted=retryable and attempt > max_retries,
                            trace_id=get_trace_id(),
                        )
                        raise
                    delay = (
                        _retry_after_seconds(exc)
                        or _backoff_delay(attempt, bd, md, jt)
                    )
                    _session_stats["retries"] += 1
                    logger.info(
                        "stream_retry",
                        op=op,
                        attempt=attempt,
                        delay=delay,
                        error=repr(exc),
                        trace_id=get_trace_id(),
                    )
                    await asyncio.sleep(delay)
                    continue

                if attempt > 1:
                    _session_stats["recoveries"] += 1
                    logger.info(
                        "stream_recovered",
                        op=op,
                        attempt=attempt,
                        trace_id=get_trace_id(),
                    )
                if breaker is not None:
                    breaker.record_success()
                yield first
                async for chunk in gen:
                    yield chunk
                return

        return wrapped

    return decorate


__all__ = [
    "CircuitBreaker",
    "CircuitOpenError",
    "get_session_stats",
    "is_retryable",
    "reset_session_stats",
    "with_retry",
    "with_stream_retry",
]
