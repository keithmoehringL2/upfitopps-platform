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

    conn = connect()
    try:
        while not _stop:
            job = jobs.claim_next_job(conn)
            if job is None:
                time.sleep(config.POLL_INTERVAL_SECONDS)
                continue
            _process(conn, job)
    finally:
        conn.close()
        log.info("prep worker stopped")


if __name__ == "__main__":
    run()
