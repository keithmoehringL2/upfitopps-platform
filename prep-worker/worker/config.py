"""Worker configuration, all from environment variables (no secrets in code)."""

from __future__ import annotations

import os

# Connection string for the SEPARATE `prep` Neon database. Never the platform's
# DATABASE_URL. Set in the worker's environment (Render), and in .env for local.
PREP_DATABASE_URL = os.environ.get("PREP_DATABASE_URL", "")

# How long to sleep when no job is waiting, in seconds.
POLL_INTERVAL_SECONDS = float(os.environ.get("PREP_WORKER_POLL_SECONDS", "5"))

# A failed job is retried (set back to pending) until it has been attempted this
# many times, then it is marked failed. A batch that fails never redoes the
# batches that already finished — each batch is its own job.
MAX_ATTEMPTS = int(os.environ.get("PREP_WORKER_MAX_ATTEMPTS", "3"))


def require_database_url() -> str:
    """Return PREP_DATABASE_URL or exit with a clear message."""
    if not PREP_DATABASE_URL:
        raise SystemExit(
            "PREP_DATABASE_URL is not set. Point it at the separate `prep` Neon "
            "database (never the platform DATABASE_URL)."
        )
    return PREP_DATABASE_URL
