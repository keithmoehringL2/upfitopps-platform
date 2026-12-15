"""VIO processor roll-up (VP-2): turn an Adrian Steel VIO workbook into one record
per company per confirmed address, with fleet counts.

Based on L2's reference notebook (docs/vio_rollup.py), rewritten as pure,
dependency-light functions (no pandas) operating on row dicts, so the roll-up is
unit-testable without a workbook. `read_vio_rows` (openpyxl) is the only part that
touches a file.

Real-file notes (Houston Dec 2025):
  - Only the two full-detail tabs are processed: "Pickups VIO" and "Van VIO".
    Tab names may carry trailing spaces, so they're matched trimmed + upper-cased.
  - The two tabs have DIFFERENT column layouts (the Pickups tab has a VEHICLE_TYPE
    column, the Van tab does not), so columns are read BY HEADER NAME, not position.
  - Truck vs van is tagged by SOURCE TAB (Pickups → truck, Van → van), which is
    robust; the VEHICLE_TYPE cell is unreliable.
"""

from __future__ import annotations

import re
from collections import Counter
from typing import Iterable, Iterator, Optional

from . import cleanup

# trimmed+upper tab name -> vehicle tab marker
VIO_TABS = {"PICKUPS VIO": "pickup", "VAN VIO": "van"}

# columns we read from a VIO tab (by header name); others ignored
_NEEDED = {
    "REG_NAME", "REG_ADDRESS", "CITY", "STATE", "ZIP", "REG_CARRIER_TYPE",
    "SECONDARY_NAME", "MAKE", "SERIES", "YR_MDL", "FIRST_NAME", "LAST_NAME",
    "TITLE", "BUS_PHONE", "SIC4_DESC", "SIC2_DESC", "TOTAL_UNITS",
}

_PO_BOX = re.compile(r"^\s*(P\.?\s*O\.?\s*(BOX|B)\b|POB\b|BOX\b|POST\s+OFFICE\s+BOX\b)", re.I)
_WS = re.compile(r"\s+")
VIO_NAME_MAX = 30  # Adrian Steel truncates registration names at 30 chars (VP-6)
FLEET_LIST_MAX = 10


def _text(value: object) -> str:
    if value is None:
        return ""
    return _WS.sub(" ", str(value)).strip()


def _strip_float(s: str) -> str:
    """'7137727466.0' -> '7137727466' (Excel numbers arriving as text)."""
    return re.sub(r"\.0+$", "", s)


def clean_vio_address(value: object) -> str:
    v = _text(value)
    return "" if _PO_BOX.match(v) else v


def _to_int(value: object) -> int:
    s = _strip_float(_text(value))
    try:
        return int(float(s)) if s else 0
    except ValueError:
        return 0


def most_common(values: Iterable[str]) -> str:
    vals = [v for v in values if v]
    return Counter(vals).most_common(1)[0][0] if vals else ""


def is_truncated(reg_name: Optional[str]) -> bool:
    """VP-6: a registration name of exactly 30 characters is cut off."""
    return len(_text(reg_name)) == VIO_NAME_MAX


def _titlecase_city(s: str) -> str:
    return " ".join(w.capitalize() for w in _text(s).split())


def fleet_text(rows: list[dict]) -> str:
    """"MAKE SERIES YR (xN); …" most-common first, capped, with "+N more"."""
    counts: Counter[str] = Counter()
    for r in rows:
        make = _text(r.get("MAKE"))
        series = _text(r.get("SERIES"))
        if make and series.upper().startswith(make.upper() + " "):
            series = series[len(make) + 1:]  # "RAM RAM PROMASTER" -> "RAM PROMASTER"
        year = _strip_float(_text(r.get("YR_MDL")))
        label = " ".join(p for p in [make, series, year] if p)
        if label:
            counts[label] += _to_int(r.get("TOTAL_UNITS")) or 1
    ordered = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))
    parts = [f"{label} (x{n})" for label, n in ordered[:FLEET_LIST_MAX]]
    extra = len(ordered) - FLEET_LIST_MAX
    if extra > 0:
        parts.append(f"+{extra} more")
    return "; ".join(parts)


def _group_key(row: dict) -> tuple[str, str, str]:
    name = _text(row.get("REG_NAME")).upper()
    addr = clean_vio_address(row.get("REG_ADDRESS")).upper()
    zip5 = cleanup.normalize_zip(_strip_float(_text(row.get("ZIP")))) or ""
    return (name, addr, zip5)


def roll_up(rows: Iterable[dict]) -> list[dict]:
    """Group vehicle rows into one record per company per address (name + street
    + zip). Each row must carry a "_vtab" marker ('pickup' or 'van')."""
    groups: dict[tuple[str, str, str], list[dict]] = {}
    for r in rows:
        groups.setdefault(_group_key(r), []).append(r)

    companies: list[dict] = []
    for (name_key, _addr_key, zip5), g in sorted(groups.items()):
        contacts = [
            (f, l, t)
            for f, l, t in (
                (_text(r.get("FIRST_NAME")), _text(r.get("LAST_NAME")), _text(r.get("TITLE")))
                for r in g
            )
            if f or l
        ]
        first, last, title = Counter(contacts).most_common(1)[0][0] if contacts else ("", "", "")
        total = sum(_to_int(r.get("TOTAL_UNITS")) for r in g)
        trucks = sum(_to_int(r.get("TOTAL_UNITS")) for r in g if r.get("_vtab") == "pickup")
        vans = sum(_to_int(r.get("TOTAL_UNITS")) for r in g if r.get("_vtab") == "van")
        reg_name = _text(g[0].get("REG_NAME"))
        companies.append({
            "reg_name": reg_name,
            "name_truncated": is_truncated(reg_name),
            "street": cleanup.titlecase_address(clean_vio_address(g[0].get("REG_ADDRESS"))),
            "city": _titlecase_city(most_common([_text(r.get("CITY")) for r in g])),
            "state": cleanup.normalize_state(most_common([_text(r.get("STATE")) for r in g])),
            "zip5": zip5,
            "phone": cleanup.normalize_phone(most_common([_strip_float(_text(r.get("BUS_PHONE"))) for r in g])),
            "first_name": first,
            "last_name": last,
            "title": title,
            "reg_carrier_type": most_common([_text(r.get("REG_CARRIER_TYPE")) for r in g]),
            "secondary_name": most_common([_text(r.get("SECONDARY_NAME")) for r in g]),
            "sic4_desc": most_common([_text(r.get("SIC4_DESC")) for r in g]),
            "sic2_desc": most_common([_text(r.get("SIC2_DESC")) for r in g]),
            "fleet": fleet_text(g),
            "total_vehicles": total,
            "truck_count": trucks,
            "van_count": vans,
            "vehicle_rows": len(g),
        })
    return companies


# ---------- industry selection (VP-3) ----------

def apply_industry_selection(
    companies: list[dict],
    selected: Optional[set[str]],
    industries: set[str],
    sic_to_industry: dict[str, str],
) -> list[dict]:
    """Annotate each company with industry + industry_status:
      - mapped + (no selection OR in selection) -> status "" (processed)
      - mapped + not in selection               -> "industry not selected" (VP-3 set aside)
      - unmapped SIC                             -> "unmapped" (M2; never dropped)
    `selected` None/empty means include everything (nothing excluded by default)."""
    for c in companies:
        industry = cleanup.map_industry(c.get("sic4_desc"), industries, sic_to_industry)
        c["industry"] = industry
        if industry is None:
            c["industry_status"] = "unmapped"
        elif selected and industry not in selected:
            c["industry_status"] = "industry not selected"
        else:
            c["industry_status"] = ""
    return companies


def unmapped_sic_summary(companies: list[dict]) -> list[dict]:
    """Per-run list of unmapped SIC descriptions by frequency (M2 list confirmation)."""
    agg: dict[str, dict] = {}
    for c in companies:
        if c.get("industry_status") != "unmapped":
            continue
        key = c.get("sic4_desc") or ""
        row = agg.setdefault(key, {"sic4_desc": key, "sic2_desc": c.get("sic2_desc") or "",
                                   "companies": 0, "vehicles": 0})
        row["companies"] += 1
        row["vehicles"] += int(c.get("total_vehicles") or 0)
    return sorted(agg.values(), key=lambda r: -r["vehicles"])


# ---------- file reading (openpyxl) ----------

def read_vio_rows(path: str) -> Iterator[dict]:
    """Yield row dicts from the two full-detail VIO tabs, keyed by header name,
    each tagged with "_vtab" ('pickup'/'van'). Reads by header name because the
    tabs' column layouts differ. openpyxl read-only to stream large sheets."""
    import openpyxl  # lazy: only the VIO processor needs it

    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    try:
        for ws in wb.worksheets:
            vtab = VIO_TABS.get((ws.title or "").strip().upper())
            if not vtab:
                continue
            rows = ws.iter_rows(values_only=True)
            try:
                header = [(_text(h)).upper() for h in next(rows)]
            except StopIteration:
                continue
            idx = {name: i for i, name in enumerate(header) if name in _NEEDED}
            for raw in rows:
                rec = {name: (raw[i] if i < len(raw) else None) for name, i in idx.items()}
                rec["_vtab"] = vtab
                yield rec
    finally:
        wb.close()
