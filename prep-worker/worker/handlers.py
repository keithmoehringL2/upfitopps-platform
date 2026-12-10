"""Concrete stage handlers. Importing this module registers them (via @register).
__main__ imports it so the worker knows them. Piece 11 adds `clean_up` (SH-2).
"""

from __future__ import annotations

import logging
from typing import Any

import psycopg

from . import cleanup
from .stages import register

log = logging.getLogger("worker.handlers")


def _load_reference(conn: psycopg.Connection, settings_version_id: Any):
    """Versioned reference lists for a settings version (free-mail, industries, SIC)."""
    free: set[str] = set()
    industries: set[str] = set()
    sic: dict[str, str] = {}
    if settings_version_id is None:
        return free, industries, sic
    for row in conn.execute(
        "SELECT domain FROM prep_free_mail_domains WHERE settings_version_id=%s", (settings_version_id,)
    ).fetchall():
        free.add(row["domain"].lower())
    for row in conn.execute(
        "SELECT name FROM prep_industries WHERE settings_version_id=%s", (settings_version_id,)
    ).fetchall():
        industries.add(row["name"])
    for row in conn.execute(
        "SELECT sic, industry FROM prep_sic_mappings WHERE settings_version_id=%s", (settings_version_id,)
    ).fetchall():
        sic[row["sic"]] = row["industry"]
    return free, industries, sic


@register("clean_up")
def clean_up(conn: psycopg.Connection, job: dict[str, Any]) -> int:
    """SH-2: normalize a run's source records in place (name, address title-case,
    state, zip5, phone→E.164, root domain, industry). Returns the record count."""
    payload = job.get("payload") or {}
    run_id = payload.get("run_id") or job.get("run_id")

    run = conn.execute("SELECT settings_version_id FROM prep_runs WHERE id=%s", (run_id,)).fetchone()
    settings_version_id = run["settings_version_id"] if run else None
    _free, industries, sic = _load_reference(conn, settings_version_id)

    rows = conn.execute(
        "SELECT id, name, street, city, state, zip5, phone, website, industry "
        "FROM prep_source_records WHERE run_id=%s",
        (run_id,),
    ).fetchall()

    n = 0
    with conn.transaction():
        for r in rows:
            name = cleanup.normalize_name(r["name"]) or None
            street = cleanup.titlecase_address(r["street"]) or None
            city = cleanup.titlecase_name(cleanup.collapse_ws(r["city"] or "")) or None
            state = cleanup.normalize_state(r["state"]) or None
            zip5 = cleanup.normalize_zip(r["zip5"]) or None
            phone = cleanup.normalize_phone(r["phone"])
            root = cleanup.root_domain(r["website"])
            industry = cleanup.map_industry(r["industry"], industries, sic) or r["industry"]
            conn.execute(
                "UPDATE prep_source_records SET name=%s, street=%s, city=%s, state=%s, "
                "zip5=%s, phone=%s, root_domain=%s, industry=%s WHERE id=%s",
                (name, street, city, state, zip5, phone, root, industry, r["id"]),
            )
            n += 1

    log.info("clean_up run=%s records=%s", run_id, n)
    return n
