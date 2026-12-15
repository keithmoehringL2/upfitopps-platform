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

from . import cleanup, namecheck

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


# ---------- entity check (VP-4 / M3) ----------
# Review-only. A flagged record is NEVER removed — it goes to the M3 queue for a
# human to keep or exclude. Lessor/dealer flags are suppressed when the run
# includes a dealer/leasing industry (see ENTITY_EXEMPTION_INDUSTRIES).

ENTITY_EXEMPTION_INDUSTRIES = {"Auto Dealers", "Vehicle Leasing & Rental"}

_BUSINESS_SUFFIXES = {"LLC", "L.L.C.", "INC", "INC.", "CORP", "CORP.", "CO", "CO.",
                      "LTD", "LTD.", "LP", "L.P.", "LLP", "PLLC", "PC", "PA"}
_HOLDING_KW = {"HOLDING", "HOLDINGS"}
_HOLDING_PHRASES = ("FAMILY TRUST", "LIVING TRUST", "REVOCABLE TRUST", "FAMILY LP")
# fleet lessors / finance arms, usually in SECONDARY_NAME
_LESSOR_KW = ("ENTERPRISE", "FORD MOTOR CREDIT", "GM FINANCIAL", "ALLY", "WHEELS INC",
              "PENSKE", "RYDER", "DONLEN", "LEASEPLAN", "ELEMENT FLEET", "MERCHANTS FLEET",
              "FLEET MANAGEMENT", "LEASING", "LEASE", "RENT A CAR", "RENTAL")
# dealership-style registrant names
_DEALER_KW = ("MOTORS", "AUTO SALES", "AUTO GROUP", "AUTOPLEX", "AUTO MALL",
              "DEALERSHIP", "CHEVROLET", "CDJR", "FORD LINCOLN", "AUTONATION")

_ALNUM = re.compile(r"[^A-Z0-9 ]")


def _norm_cmp(s: object) -> str:
    return _ALNUM.sub("", _text(s).upper()).strip()


def looks_like_person(reg_name: object, first: object, last: object) -> bool:
    """The registrant is an individual: the name is (first last) / (last first)
    with no business suffix. Uses the VIO contact fields for precision."""
    first_n, last_n = _norm_cmp(first), _norm_cmp(last)
    if not (first_n and last_n):
        return False
    tokens = _norm_cmp(reg_name).split()
    if not (2 <= len(tokens) <= 3):
        return False
    # every token must be the first name, the last name, or a middle initial —
    # so "Allan Edwards Builder" (a trade word) is NOT a person.
    allowed = {first_n, last_n}
    if any(t not in allowed and len(t) != 1 for t in tokens):
        return False
    return first_n in tokens and last_n in tokens


def looks_like_holding(reg_name: object) -> bool:
    up = _text(reg_name).upper()
    toks = set(_norm_cmp(reg_name).split())
    return bool(toks & _HOLDING_KW) or any(p in up for p in _HOLDING_PHRASES)


def looks_like_lessor_or_dealer(reg_name: object, secondary_name: object, carrier_type: object) -> bool:
    if _text(carrier_type).upper() == "DEALER":
        return True
    name_up = _text(reg_name).upper()
    sec_up = _text(secondary_name).upper()
    if any(k in sec_up for k in _LESSOR_KW) or any(k in name_up for k in _LESSOR_KW):
        return True
    return any(k in name_up for k in _DEALER_KW)


def classify_entity(company: dict, exemption_active: bool) -> Optional[str]:
    """Return the M3 entity-check reason, or None to keep as a normal record.
    exemption_active = the run includes a dealer/leasing industry (VP-4), which
    suppresses the lessor/dealer flag (but never the person/holding flags)."""
    if looks_like_person(company.get("reg_name"), company.get("first_name"), company.get("last_name")):
        return "person"
    if looks_like_holding(company.get("reg_name")):
        return "holding_company"
    if not exemption_active and looks_like_lessor_or_dealer(
        company.get("reg_name"), company.get("secondary_name"), company.get("reg_carrier_type")
    ):
        return "lessor_or_dealer"
    return None


def apply_entity_check(companies: list[dict], selected: Optional[set[str]]) -> list[dict]:
    """Annotate each company with entity_flag (None = normal). Review-only: a
    non-None flag means the record goes to M3, held until a human resolves it."""
    exemption_active = bool(selected) and bool(set(selected) & ENTITY_EXEMPTION_INDUSTRIES)
    for c in companies:
        c["entity_flag"] = classify_entity(c, exemption_active)
    return companies


# ---------- VIO names (VP-6) ----------
# VIO registration names have two problems: abbreviations ("ELGE PLMG HTG") and a
# hard 30-char cutoff. We expand known abbreviations (from the seeded name-words
# table) for search/matching only, and treat the last word of a truncated name as
# a fragment — never expanded, matched only as the START of a word.

_LEGAL = cleanup._LEGAL_SUFFIXES
_VOWELS = set("aeiou")
_NAME_SPLIT = re.compile(r"[^a-z0-9]+")


def _name_words(reg_name: object) -> list[str]:
    return [t for t in _NAME_SPLIT.split(_text(reg_name).lower()) if t]


def _expanded_body(reg_name: object, abbrev: dict, truncated: bool) -> list[str]:
    """Expanded words with the legal suffix dropped and, when truncated, the final
    fragment word removed (it is never expanded or used as a whole word)."""
    raw = _name_words(reg_name)
    body = raw[:-1] if truncated else raw
    return [abbrev.get(w, w) for w in body if w not in _LEGAL]


def _fragment(reg_name: object, truncated: bool) -> str:
    if not truncated:
        return ""
    raw = _name_words(reg_name)
    return raw[-1] if raw else ""


def expand_vio_name(reg_name: object, abbrev: dict, truncated: bool = False) -> list[str]:
    """Standard words for matching: body expanded, fragment (if any) kept as-is."""
    body = _expanded_body(reg_name, abbrev, truncated)
    frag = _fragment(reg_name, truncated)
    return body + [frag] if frag else body


def fallback_display_name(reg_name: object, abbrev: dict, truncated: bool = False) -> str:
    """VP-6 fallback when no website/Google name: known abbreviations expanded,
    title-cased, legal suffix removed; a cut-off fragment is kept as is."""
    body = _expanded_body(reg_name, abbrev, truncated)
    display = cleanup.normalize_name(" ".join(body)) if body else ""
    frag = _fragment(reg_name, truncated)
    if frag:
        display = f"{display} {frag.capitalize()}".strip()
    return display


def vio_search_terms(
    reg_name: object, city: object, street: object, abbrev: dict, truncated: bool = False
) -> list[str]:
    """Google lookup text (SH-8/VP-6): expanded-name + city, then + street. A
    flagged fragment is left out of the search text."""
    name = " ".join(_expanded_body(reg_name, abbrev, truncated)).strip()
    city_s, street_s = _text(city).strip(), _text(street).strip()
    terms: list[str] = []
    if name and city_s:
        terms.append(f"{name} {city_s}")
    if name and street_s:
        terms.append(f"{name} {street_s}")
    if not terms and name:
        terms.append(name)
    return terms


def score_vio_name(
    vio_name: object, site_name: object, abbrev: dict, generic: set, truncated: bool = False
) -> tuple[float, bool]:
    """Name-match score for a VIO name vs a candidate site name. When truncated,
    the whole name is matched as the START of the other name (missing trailing
    words don't count against it) and the fragment matches as a word prefix."""
    if not truncated:
        return namecheck.score_names(_text(vio_name), _text(site_name), abbrev, generic)
    raw = _name_words(vio_name)
    if not raw:
        return 0.0, False
    frag = raw[-1]
    body_str = " ".join(abbrev.get(w, w) for w in raw[:-1] if w not in _LEGAL)
    body_distinct, body_all = namecheck.normalize(body_str, abbrev, generic)
    _, site_all = namecheck.normalize(_text(site_name), abbrev, generic)
    if not site_all:
        return 0.0, False
    body_ok = body_all <= site_all
    frag_ok = any(t.startswith(frag) for t in site_all) if frag else True
    if body_ok and frag_ok:
        distinctive = bool(body_distinct & site_all) or bool(body_distinct) or not body_all
        return 0.9, distinctive
    # not a clean start-of-name match — score the expanded fallback normally
    return namecheck.score_names(f"{body_str} {frag}".strip(), _text(site_name), abbrev, generic)


def _looks_like_abbrev(word: str) -> bool:
    """Vowel-free consonant clusters (PLMG, HTG, DMH, MGMT) read as abbreviations;
    real words almost always carry an a/e/i/o, so requiring zero keeps the list
    clean (precision over recall — L2 adds the rest as they surface)."""
    w = word.lower()
    if not (3 <= len(w) <= 6) or not w.isalpha():
        return False
    return not any(c in _VOWELS for c in w)


def find_unknown_abbreviations(names: Iterable[object], abbrev: dict) -> list[tuple[str, int]]:
    """Abbreviation-like words not in the table, by frequency — the per-run list
    L2 reviews to extend the table (M2). AI may suggest; nothing added unconfirmed.
    The cut-off fragment of a truncated name is skipped (it's not an abbreviation)."""
    counts: Counter = Counter()
    for nm in names:
        words = _name_words(nm)
        if is_truncated(nm) and words:
            words = words[:-1]
        for w in words:
            if w in abbrev or w in _LEGAL:
                continue
            if _looks_like_abbrev(w):
                counts[w] += 1
    return counts.most_common()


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

def read_vio_rows(source: object) -> Iterator[dict]:
    """Yield row dicts from the two full-detail VIO tabs, keyed by header name,
    each tagged with "_vtab" ('pickup'/'van'). Reads by header name because the
    tabs' column layouts differ. openpyxl read-only to stream large sheets.
    `source` is a file path or a file-like object (e.g. BytesIO of stored bytes)."""
    import openpyxl  # lazy: only the VIO processor needs it

    wb = openpyxl.load_workbook(source, read_only=True, data_only=True)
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
