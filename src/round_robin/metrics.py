"""Process-wide metrics — counters, gauges, and a Prometheus text renderer.

Tiny single-file metrics implementation. We avoid the prometheus_client
dependency because round-robin runs as a desktop app and we don't want a
multiprocess registry / WSGI wrapper. The Studio dashboard just needs a
scrapeable text endpoint and a parallel JSON snapshot for live SSE.

Public surface:

* :class:`Counter`           — monotonically increasing counter
* :class:`Gauge`             — point-in-time value (set / inc / dec)
* :class:`Histogram`         — fixed-bucket histogram (review latencies)
* :class:`Metrics`           — registry holding everything the app exposes
* :func:`render_prometheus`  — text/plain rendering compatible with Prom 0.0.4
* :func:`snapshot`           — JSON-friendly dict for live dashboards

The module-level :data:`METRICS` singleton is wired into :mod:`server` and
:mod:`review`. Tests can construct a fresh :class:`Metrics` instance for
isolation.
"""
from __future__ import annotations

import threading
import time
from collections import defaultdict
from collections.abc import Iterable
from dataclasses import dataclass, field
from typing import Any


# ── primitive metric types ──────────────────────────────────────────────────


@dataclass
class Counter:
    name: str
    help: str
    _value: float = 0.0

    def inc(self, n: float = 1.0) -> None:
        self._value += n

    @property
    def value(self) -> float:
        return self._value


@dataclass
class Gauge:
    name: str
    help: str
    _value: float = 0.0

    def set(self, v: float) -> None:
        self._value = v

    def inc(self, n: float = 1.0) -> None:
        self._value += n

    def dec(self, n: float = 1.0) -> None:
        self._value -= n

    @property
    def value(self) -> float:
        return self._value


@dataclass
class Histogram:
    name: str
    help: str
    buckets: tuple[float, ...]
    _counts: dict[float, int] = field(default_factory=lambda: defaultdict(int))
    _sum: float = 0.0
    _count: int = 0

    def observe(self, v: float) -> None:
        self._sum += v
        self._count += 1
        for b in self.buckets:
            if v <= b:
                self._counts[b] += 1

    @property
    def total_sum(self) -> float:
        return self._sum

    @property
    def total_count(self) -> int:
        return self._count

    @property
    def bucket_counts(self) -> dict[float, int]:
        return dict(self._counts)


# ── registry ────────────────────────────────────────────────────────────────


class Metrics:
    """Round-robin's metrics registry."""

    DEFAULT_LATENCY_BUCKETS = (
        0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0, 10.0, 30.0, 60.0, 120.0, 300.0,
    )

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.reviews_started = Counter(
            "round_robin_reviews_started_total",
            "Total review requests admitted (excludes 4xx/429).",
        )
        self.reviews_completed = Counter(
            "round_robin_reviews_completed_total",
            "Reviews that ran to completion (overall status=completed).",
        )
        self.reviews_partial = Counter(
            "round_robin_reviews_partial_total",
            "Reviews where at least one reviewer succeeded but some failed.",
        )
        self.reviews_failed = Counter(
            "round_robin_reviews_failed_total",
            "Reviews where every reviewer failed.",
        )
        self.reviews_truncated = Counter(
            "round_robin_reviews_truncated_total",
            "Review runs in which at least one reviewer hit its token budget.",
        )
        self.reviews_in_flight = Gauge(
            "round_robin_reviews_in_flight",
            "Currently running reviews.",
        )
        self.queue_depth = Gauge(
            "round_robin_queue_depth",
            "Reviews queued because LM Studio is degraded (Phase 4).",
        )
        self.tokens_streamed = Counter(
            "round_robin_tokens_streamed_total",
            "Total tokens forwarded across all reviewers.",
        )
        self.circuit_state = Gauge(
            "round_robin_circuit_state",
            "LM Studio circuit breaker (0=closed, 1=half_open, 2=open).",
        )
        self.review_latency = Histogram(
            "round_robin_review_latency_seconds",
            "End-to-end review latency in seconds.",
            buckets=self.DEFAULT_LATENCY_BUCKETS,
        )
        # resilience counters mirrored from get_session_stats() at scrape time.
        self.retries_total = Counter(
            "round_robin_resilience_retries_total",
            "Retries attempted by the resilience layer.",
        )
        self.failures_total = Counter(
            "round_robin_resilience_failures_total",
            "Calls that exhausted retries or were classified non-retryable.",
        )
        self.recoveries_total = Counter(
            "round_robin_resilience_recoveries_total",
            "Calls that succeeded after at least one retry.",
        )

    # ── helpers used by the SSE event-loop snapshot ───────────────────

    def all_counters(self) -> Iterable[Counter]:
        with self._lock:
            return [
                self.reviews_started,
                self.reviews_completed,
                self.reviews_partial,
                self.reviews_failed,
                self.reviews_truncated,
                self.tokens_streamed,
                self.retries_total,
                self.failures_total,
                self.recoveries_total,
            ]

    def all_gauges(self) -> Iterable[Gauge]:
        with self._lock:
            return [self.reviews_in_flight, self.queue_depth, self.circuit_state]

    def all_histograms(self) -> Iterable[Histogram]:
        with self._lock:
            return [self.review_latency]


METRICS = Metrics()  # process-wide singleton


# ── Prometheus rendering ───────────────────────────────────────────────────


def _esc(s: str) -> str:
    """Escape characters Prometheus reserves in HELP lines."""
    return s.replace("\\", "\\\\").replace("\n", "\\n")


def render_prometheus(m: Metrics | None = None) -> str:
    """Render the registry in Prometheus text-exposition format (0.0.4).

    Stable line ordering (counters → gauges → histograms) so tests can compare
    bytes when needed.
    """
    m = m or METRICS
    out: list[str] = []
    for c in m.all_counters():
        out.append(f"# HELP {c.name} {_esc(c.help)}")
        out.append(f"# TYPE {c.name} counter")
        out.append(f"{c.name} {c.value}")
    for g in m.all_gauges():
        out.append(f"# HELP {g.name} {_esc(g.help)}")
        out.append(f"# TYPE {g.name} gauge")
        out.append(f"{g.name} {g.value}")
    for h in m.all_histograms():
        out.append(f"# HELP {h.name} {_esc(h.help)}")
        out.append(f"# TYPE {h.name} histogram")
        cumulative = 0
        counts = h.bucket_counts
        for b in h.buckets:
            cumulative = max(cumulative, counts.get(b, 0))
            out.append(f'{h.name}_bucket{{le="{b}"}} {cumulative}')
        out.append(f'{h.name}_bucket{{le="+Inf"}} {h.total_count}')
        out.append(f"{h.name}_sum {h.total_sum}")
        out.append(f"{h.name}_count {h.total_count}")
    return "\n".join(out) + "\n"


# ── live-event snapshot (consumed by /api/events) ──────────────────────────


def snapshot(m: Metrics | None = None, *, extras: dict[str, Any] | None = None) -> dict[str, Any]:
    """JSON-friendly snapshot of the entire registry. Suitable for streaming
    on /api/events for the no-coder dashboard."""
    m = m or METRICS
    snap: dict[str, Any] = {
        "type": "metrics",
        "timestamp_unix": time.time(),
        "counters": {c.name: c.value for c in m.all_counters()},
        "gauges": {g.name: g.value for g in m.all_gauges()},
        "histograms": {
            h.name: {
                "sum": h.total_sum,
                "count": h.total_count,
                "buckets": {str(b): n for b, n in h.bucket_counts.items()},
            }
            for h in m.all_histograms()
        },
    }
    if extras:
        snap.update(extras)
    return snap


# ── circuit-state mapping helper ────────────────────────────────────────────


def circuit_state_value(state: str) -> int:
    return {"closed": 0, "half_open": 1, "open": 2}.get(state, 0)


__all__ = [
    "Counter",
    "Gauge",
    "Histogram",
    "METRICS",
    "Metrics",
    "circuit_state_value",
    "render_prometheus",
    "snapshot",
]
