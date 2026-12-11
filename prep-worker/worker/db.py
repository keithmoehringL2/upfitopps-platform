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
    # autocommit=True: each bare statement commits on its own, and explicit
    # `with conn.transaction():` blocks (job claims, the clean-up batch) are real
    # transactions that commit on exit. With autocommit=False a bare SELECT would
    # open a transaction and later `with conn.transaction()` writes would become
    # uncommitted savepoints that roll back when the connection closes.
    return psycopg.connect(require_database_url(), autocommit=True, row_factory=dict_row)
