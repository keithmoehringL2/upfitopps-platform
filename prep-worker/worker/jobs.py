"""Job-queue operations on prep_jobs / prep_job_timings.

Claiming uses SELECT … FOR UPDATE SKIP LOCKED so many workers can run without
grabbing the same job. We flip the claimed row to 'claimed' inside the same
transaction, so the row is spoken for the moment the lock is released.
"""

from __future__ import annotations

import datetime as dt
from typing import Any, Optional

import psycopg

# Lock the oldest pending job (skipping rows other workers hold) and claim it.
_CLAIM_SQL = """
WITH next AS (
    SELECT id
    FROM prep_jobs
    WHERE status = 'pending'
    ORDER BY created_at
    FOR UPDATE SKIP LOCKED
    LIMIT 1
)
UPDATE prep_jobs AS j
SET status = 'claimed',
    attempts = j.attempts + 1,
    claimed_at = now(),
    updated_at = now()
FROM next
WHERE j.id = next.id
RETURNING j.*;
"""


def claim_next_job(conn: psycopg.Connection) -> Optional[dict[str, Any]]:
    with conn.transaction():
        row = conn.execute(_CLAIM_SQL).fetchone()
    return row


def mark_running(conn: psycopg.Connection, job_id: Any) -> None:
    with conn.transaction():
        conn.execute(
            "UPDATE prep_jobs SET status='running', started_at=now(), updated_at=now() WHERE id=%s",
            (job_id,),
        )


def mark_done(conn: psycopg.Connection, job_id: Any, record_count: int) -> None:
    with conn.transaction():
        conn.execute(
            "UPDATE prep_jobs SET status='done', finished_at=now(), record_count=%s, "
            "error=NULL, updated_at=now() WHERE id=%s",
            (record_count, job_id),
        )


def mark_failed_or_retry(conn: psycopg.Connection, job: dict[str, Any], error: str, max_attempts: int) -> bool:
    """Set the job back to 'pending' if it has attempts left, else 'failed'.

    Returns True if it will be retried.
    """
    retry = job["attempts"] < max_attempts
    new_status = "pending" if retry else "failed"
    with conn.transaction():
        conn.execute(
            "UPDATE prep_jobs SET status=%s, error=%s, "
            "finished_at = CASE WHEN %s THEN NULL ELSE now() END, updated_at=now() WHERE id=%s",
            (new_status, error, retry, job["id"]),
        )
        # Out of attempts: the run can't progress, so say so instead of leaving
        # it showing "running" forever. Finished/canceled runs are left alone.
        if not retry and job.get("run_id"):
            conn.execute(
                "UPDATE prep_runs SET status='failed', finished_at=now() "
                "WHERE id=%s AND status IN ('pending','running')",
                (job["run_id"],),
            )
    return retry


def record_timing(
    conn: psycopg.Connection,
    job: dict[str, Any],
    record_count: int,
    started_at: dt.datetime,
    finished_at: dt.datetime,
) -> None:
    with conn.transaction():
        conn.execute(
            "INSERT INTO prep_job_timings (run_id, job_id, stage, record_count, started_at, finished_at) "
            "VALUES (%s, %s, %s, %s, %s, %s)",
            (job["run_id"], job["id"], job["stage"], record_count, started_at, finished_at),
        )
