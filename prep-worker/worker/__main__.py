"""Worker entrypoint: claim jobs, run their stage handler, record timings.

Run with `python -m worker`. Stops cleanly on SIGINT/SIGTERM after the current
job finishes (Render sends SIGTERM on deploy/scale-down).
"""

from __future__ import annotations

import datetime as dt
import logging
import signal
import time
from typing import Any

import psycopg

from . import config, handlers, jobs, stages  # noqa: F401 (handlers registers stage handlers)
from .db import connect

log = logging.getLogger("worker")

_stop = False


def _handle_signal(signum: int, _frame: Any) -> None:
    global _stop
    _stop = True
    log.info("received signal %s; finishing current job then exiting", signum)


def _utcnow() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


# A dropped/closed DB connection surfaces as one of these; Neon closes idle or
# migrating connections, so the worker must reconnect rather than crash.
_CONN_ERRORS = (psycopg.OperationalError, psycopg.InterfaceError)
_RECONNECT_MAX_DELAY = 30.0


def _interruptible_sleep(seconds: float) -> None:
    """Sleep, but wake promptly if a stop signal arrives (so SIGTERM during a
    poll or reconnect backoff exits without waiting out the whole interval)."""
    end = time.monotonic() + seconds
    while not _stop:
        remaining = end - time.monotonic()
        if remaining <= 0:
            return
        time.sleep(min(0.5, remaining))


def _connect_with_retry() -> psycopg.Connection | None:
    """Connect, retrying with exponential backoff on connection errors. Returns
    None if a stop signal arrives before a connection is established."""
    delay = 1.0
    while not _stop:
        try:
            return connect()
        except _CONN_ERRORS as exc:
            log.warning("db connect failed (%s); retrying in %.0fs", exc, delay)
            _interruptible_sleep(delay)
            delay = min(delay * 2, _RECONNECT_MAX_DELAY)
    return None


def _process(conn: psycopg.Connection, job: dict[str, Any]) -> None:
    jobs.mark_running(conn, job["id"])
    started = _utcnow()
    record_count = 0
    try:
        handler = stages.get_handler(job["stage"])
        record_count = handler(conn, job)
    except Exception as exc:  # noqa: BLE001 — any failure should fail/retry the job, not crash the worker
        finished = _utcnow()
        jobs.record_timing(conn, job, record_count, started, finished)
        retry = jobs.mark_failed_or_retry(conn, job, repr(exc), config.MAX_ATTEMPTS)
        log.exception("job %s stage=%s failed (retry=%s)", job["id"], job["stage"], retry)
        return
    finished = _utcnow()
    jobs.record_timing(conn, job, record_count, started, finished)
    jobs.mark_done(conn, job["id"], record_count)
    log.info(
        "job %s stage=%s done records=%s in %.2fs",
        job["id"], job["stage"], record_count, (finished - started).total_seconds(),
    )


def run() -> None:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )
    config.require_database_url()
    signal.signal(signal.SIGINT, _handle_signal)
    signal.signal(signal.SIGTERM, _handle_signal)
    log.info(
        "prep worker starting (poll=%ss, max_attempts=%s)",
        config.POLL_INTERVAL_SECONDS, config.MAX_ATTEMPTS,
    )

    conn = _connect_with_retry()
    if conn is None:
        log.info("prep worker stopped")
        return
    try:
        while not _stop:
            current: dict[str, Any] | None = None
            try:
                current = jobs.claim_next_job(conn)
                if current is None:
                    _interruptible_sleep(config.POLL_INTERVAL_SECONDS)
                    continue
                _process(conn, current)
            except _CONN_ERRORS as exc:
                # The connection dropped (idle timeout, Neon restart, network).
                # Reconnect and keep going instead of crashing the worker.
                log.warning("db connection lost (%s); reconnecting", exc)
                try:
                    conn.close()
                except Exception:  # noqa: BLE001 — already broken; closing is best-effort
                    pass
                reconnected = _connect_with_retry()
                if reconnected is None:
                    break
                conn = reconnected
                if current is not None:
                    # The in-flight job was interrupted mid-run; fail/retry it so
                    # it isn't left stuck in 'running' and unclaimable.
                    try:
                        jobs.mark_failed_or_retry(
                            conn, current, "db connection lost during processing", config.MAX_ATTEMPTS
                        )
                    except Exception:  # noqa: BLE001
                        log.exception("could not reset interrupted job %s", current.get("id"))
    finally:
        try:
            conn.close()
        except Exception:  # noqa: BLE001
            pass
        log.info("prep worker stopped")


if __name__ == "__main__":
    run()
