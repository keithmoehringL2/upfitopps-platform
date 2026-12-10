"""Database connection for the prep worker.

psycopg 3, dict rows, explicit transactions (autocommit off) so job claims use
SELECT … FOR UPDATE SKIP LOCKED inside a transaction. The worker NEVER runs DDL
or migrations — schema is owned by the Next.js repo's Drizzle migrations.
"""

from __future__ import annotations

import psycopg
from psycopg.rows import dict_row

from .config import require_database_url


def connect() -> psycopg.Connection:
    return psycopg.connect(require_database_url(), autocommit=False, row_factory=dict_row)
