"""OF-1 export: turn prep companies + contacts into the standard companies.csv /
contacts.csv rows and CSV text. Pure (no DB, no network).

Column order mirrors prep-worker/schema/companies.schema.json and
contacts.schema.json (the Piece-1 output format). company_ref is the pipeline
company id, linking a contacts row to its company (net-new rows have no platform
company_id yet).
"""

from __future__ import annotations

import csv
import io
import json
from typing import Any, Optional

from . import cleanup

COMPANY_COLUMNS = [
    "company_ref", "company_id", "company_name", "status", "address", "city", "state", "zip", "address_type",
    "phone", "email", "website", "industry", "total_vehicles", "truck_count", "van_count", "fleet_mix",
    "priority_score", "priority_note", "owner_email", "program_code", "touch_interval_days",
    "place_id", "latitude", "longitude", "source", "website_status", "identity_status",
    "excluded_from_cohort", "source_program_id", "collected_at", "priority_signals",
]

CONTACT_COLUMNS = [
    "company_ref", "company_id", "first_name", "last_name", "title", "email", "phone",
    "role_category", "current_status", "is_suggested_decision_maker", "is_possible_contact", "source", "evidence_url",
]


def _s(v: Any) -> str:
    if v is None:
        return ""
    if isinstance(v, bool):
        return "true" if v else "false"
    return str(v)


def _date(v: Any) -> str:
    if v is None:
        return ""
    try:
        return v.date().isoformat()
    except AttributeError:
        return str(v)


def company_row(c: dict, *, source: str = "local_search", owner_email: str = "", website_status: str = "",
                address_type: str = "") -> dict:
    """Map a prep_companies DB row (dict) to an OF-1 companies.csv row dict."""
    signals = c.get("priority_signals")
    return {
        "company_ref": _s(c.get("id")),
        "company_id": _s(c.get("company_id_in")),
        "company_name": _s(c.get("name")),
        "status": _s(c.get("status") or "prospect"),
        "address": cleanup.strip_po_box(c.get("address")),  # never a PO box
        "city": _s(c.get("city")),
        "state": _s(c.get("state")),
        "zip": _s(c.get("zip5")),
        "address_type": address_type if address_type in ("residential", "commercial") else "",
        "phone": _s(c.get("phone")),
        "email": _s(c.get("email")),
        "website": cleanup.company_website(c.get("website")),  # never a social page
        "industry": _s(c.get("industry")),
        "total_vehicles": _s(c.get("total_vehicles")),
        "truck_count": _s(c.get("truck_count")),
        "van_count": _s(c.get("van_count")),
        "fleet_mix": _s(c.get("fleet_text")),
        "priority_score": _s(c.get("priority_score")),
        "priority_note": _s(c.get("priority_explanation")),
        "owner_email": _s(owner_email),
        "program_code": _s(c.get("program_code")),
        "touch_interval_days": "",
        "place_id": _s(c.get("place_id")),
        "latitude": _s(c.get("lat")),
        "longitude": _s(c.get("lng")),
        "source": source,
        "website_status": _s(website_status),
        "identity_status": _s(c.get("identity_status")),
        "excluded_from_cohort": _s(bool(c.get("excluded_from_cohort"))),
        "source_program_id": _s(c.get("source_program_id")),
        "collected_at": _date(c.get("created_at")),
        "priority_signals": json.dumps(signals) if signals is not None else "",
    }


def contact_row(k: dict, company_ref: str, source_tool: str = "") -> dict:
    """Map a prep_contacts DB row to an OF-1 contacts.csv row dict. Nobody has
    looked at the contacts yet when the worker exports, so each is a possible
    contact unless it came from the distributor's own list (a client run)."""
    return {
        "company_ref": _s(company_ref),
        "company_id": "",
        "first_name": _s(k.get("first_name")),
        "last_name": _s(k.get("last_name")),
        "title": _s(k.get("title")),
        "email": _s(k.get("email")),
        "phone": _s(k.get("phone")),
        "role_category": _s(k.get("role_category")),
        "current_status": _s(k.get("current_status")),
        "is_suggested_decision_maker": _s(bool(k.get("is_suggested_decision_maker"))),
        "is_possible_contact": _s(not (k.get("source") == "manual" or (source_tool == "client" and k.get("source") == "source"))),
        # OF: source_data | website ("source" is the DB value for file contacts).
        "source": "source_data" if k.get("source") == "source" else _s(k.get("source") or "website"),
        "evidence_url": _s(k.get("evidence_url")),
    }


def to_csv(columns: list[str], rows: list[dict]) -> str:
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=columns, extrasaction="ignore", lineterminator="\n")
    w.writeheader()
    for r in rows:
        w.writerow(r)
    return buf.getvalue()
