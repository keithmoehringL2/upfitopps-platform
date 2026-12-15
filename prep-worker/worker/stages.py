"""Stage handler registry.

Each tool run is split into stage jobs over batches of records. A handler takes
(conn, job) and returns the number of records it processed (written to the
timings row). Real handlers (SH-* clean-up/address/website/name/AI, LS-* search)
arrive in later pieces; Piece 7 ships only a 'noop' stub so the loop is runnable.
"""

from __future__ import annotations

import logging
from typing import Any, Callable

import psycopg

log = logging.getLogger("worker.stages")

Handler = Callable[[psycopg.Connection, dict[str, Any]], int]

_REGISTRY: dict[str, Handler] = {}


def register(stage: str) -> Callable[[Handler], Handler]:
    def deco(fn: Handler) -> Handler:
        _REGISTRY[stage] = fn
        return fn

    return deco


def get_handler(stage: str) -> Handler:
    handler = _REGISTRY.get(stage)
    if handler is None:
        raise KeyError(
            f"No handler registered for stage {stage!r}. Registered: {sorted(_REGISTRY)}"
        )
    return handler


@register("noop")
def _noop(conn: psycopg.Connection, job: dict[str, Any]) -> int:
    """Placeholder stage so the worker is runnable end-to-end before real stages."""
    log.info("noop stage for job %s (run %s)", job["id"], job.get("run_id"))
    return 0
