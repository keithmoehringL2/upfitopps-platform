"""Client data processor (CP-1..3): pure helpers. No DB, no network.

The client file is the authority (CP-2, decision 2026-12-08 #1): client values
always win, including address and main phone. Google and website values are kept
as secondary values and only fill fields the client left empty. Status and owner
come only from the client file (CP-3).

Each staging record carries `secondary_values` (jsonb):
    {"client_fields": [...],            # record fields the client supplied (set at upload)
     "places":  {field: value, ...},    # what Google returned
     "website": {field: value, ...},    # what the business's own site showed
     "filled":  {field: "places"|"website"}}   # blanks we filled, and from where
"""

from __future__ import annotations

from typing import Any, Iterable, Optional

from . import cleanup

# Address fields move as a group: never mix the client's street with Google's ZIP.
ADDRESS_FIELDS = ("street", "unit", "city", "state", "zip5")
# Fields tracked for provenance (prep_field_values) on the assembled company.
TRACKED_FIELDS = ("name", "street", "city", "state", "zip5", "phone", "website", "industry")
# prep_source_records field → prep_companies column (only where they differ).
COMPANY_COLUMN = {"street": "address"}

STATUS_RANK = {"customer": 2, "prospect": 1}


def _blank(v: Any) -> bool:
    return v is None or (isinstance(v, str) and not v.strip())


def secondary(sv: Optional[dict]) -> dict:
    """A normalized copy of a record's secondary_values."""
    sv = dict(sv or {})
    sv.setdefault("client_fields", [])
    sv.setdefault("places", {})
    sv.setdefault("website", {})
    sv.setdefault("filled", {})
    return sv


def fill_blanks(record: dict, candidate: dict, source: str, sv: dict) -> dict:
    """CP-2: fill the record's empty fields from `candidate` (Google or website
    values) and record the candidate as secondary values. Never overwrites a
    value the record already has. Address fields fill only when the record has no
    street, and only when the candidate address agrees with the part the client
    did give (same city / ZIP) — otherwise it is a different location and stays
    a secondary value. Returns {field: new_value} to update."""
    sv[source] = {**sv.get(source, {}), **{k: v for k, v in candidate.items() if not _blank(v)}}
    updates: dict = {}
    for f, val in candidate.items():
        if f in ADDRESS_FIELDS or _blank(val):
            continue
        if _blank(record.get(f)):
            updates[f] = val
            sv["filled"][f] = source
    if _blank(record.get("street")) and not _blank(candidate.get("street")) and _address_agrees(record, candidate):
        for f in ADDRESS_FIELDS:
            if _blank(record.get(f)) and not _blank(candidate.get(f)):
                updates[f] = candidate[f]
                sv["filled"][f] = source
    return updates


def _address_agrees(record: dict, candidate: dict) -> bool:
    """The candidate's city / ZIP / state match whatever of those the client gave."""
    for f in ("zip5", "city", "state"):
        mine, theirs = record.get(f), candidate.get(f)
        if not _blank(mine) and not _blank(theirs) and str(mine).strip().lower()[:5] != str(theirs).strip().lower()[:5]:
            return False
    return True


def email_domain_website(emails: Iterable[Optional[str]], free_mail: set[str]) -> Optional[str]:
    """SH-4 step 2: a website candidate from contact email domains, skipping
    free-mail (gmail, yahoo, ...). Returns the first usable root domain."""
    for e in emails:
        email = cleanup.normalize_email(e)
        if not email:
            continue
        domain = email.split("@", 1)[1]
        if cleanup.is_free_mail(domain, free_mail):
            continue
        root = cleanup.root_domain(domain)
        if root:
            return root
    return None


def best_status(statuses: Iterable[Optional[str]]) -> Optional[str]:
    """Status ladder within a merged cluster: a customer is never downgraded."""
    best, rank = None, 0
    for s in statuses:
        r = STATUS_RANK.get((s or "").strip().lower(), 0)
        if r > rank:
            best, rank = s, r
    return best


def _same(field: str, a: Any, b: Any) -> bool:
    if field == "website":
        return (cleanup.root_domain(str(a or "")) or "") == (cleanup.root_domain(str(b or "")) or "")
    return str(a or "").strip().lower() == str(b or "").strip().lower()


def field_value_rows(company: dict, svs: list[dict], records: list[dict]) -> list[dict]:
    """CP-2 provenance for one company: every value seen per tracked field, with
    the one the company carries marked selected. `records`/`svs` are the linked
    source records and their secondary_values, primary first.
    Returns [{field, value, source, selected}] (source in prep_field_source)."""
    rows: list[dict] = []
    for f in TRACKED_FIELDS:
        start = len(rows)
        chosen = company.get(COMPANY_COLUMN.get(f, f))
        seen: set[tuple[str, str]] = set()
        for rec, sv in zip(records, svs):
            candidates: list[tuple[str, Any]] = []
            filled_from = sv["filled"].get(f)
            if f in sv["client_fields"] and not _blank(rec.get(f)):
                candidates.append(("client", rec.get(f)))
            elif not _blank(rec.get(f)):
                # Filled by us: from the recorded source; a website found by the
                # SH-4 name + city search (not tracked per field) counts as Google.
                filled_from = filled_from or "places"
                candidates.append((filled_from, rec.get(f)))
            for src in ("places", "website"):
                if not _blank(sv[src].get(f)):
                    candidates.append((src, sv[src][f]))
            for src, val in candidates:
                key = (src, str(val).strip().lower())
                if key in seen:
                    continue
                seen.add(key)
                rows.append({
                    "field": f, "value": str(val), "source": src,
                    "selected": (src == "client" or src == filled_from) and _same(f, val, chosen),
                })
        # One selected value per field: the client's when it supplied one, else the first.
        picked = [r for r in rows[start:] if r["selected"]]
        keep = next((r for r in picked if r["source"] == "client"), picked[0] if picked else None)
        for r in picked:
            r["selected"] = r is keep
    return rows
