"""Which Google listing belongs to a VIO registration (name first).

Pure: no DB, no network. The VIO phone can be a head office, a cell or a direct
line, and the VIO address can be an owner's home or an old location, so neither
can rule a listing out. The NAME decides; phone, street, ZIP and city only back
it up (operator decision, 2026-12-22):

    name       support               outcome
    same       phone/street/ZIP/city accept
    same       none                  review, listing's details filled in
    close      phone or street       accept
    close      ZIP/city or none      review, listing shown but not used
    different  anything              reject

A listing in a clearly different trade, or marked permanently closed, is never
accepted without review.
"""

from __future__ import annotations

import difflib
import re
from dataclasses import dataclass, field
from typing import Any, Iterable, Optional

from . import cleanup

SAME, CLOSE, DIFFERENT = "same", "close", "different"
ACCEPT, REVIEW, REJECT = "accept", "review", "reject"

# ── names ────────────────────────────────────────────────────────────────────
# Words that say what a company does (or its legal form), not which one it is.
# Compared after plurals are cut, so list the singular.
TRADE_WORDS = {
    "roof", "roofing", "roofer", "gutter", "guttering", "seamless", "aluminum", "sheet", "metal", "sheetmetal", "siding",
    "exterior", "construction", "const", "cons", "restoration", "remodeling", "renovation",
    "plumbing", "plumber", "heating", "cooling", "hvac", "air", "conditioning", "ac",
    "electric", "electrical", "electrician", "mechanical", "landscaping", "landscape", "lawn",
    "painting", "painter", "service", "svc", "system", "solution", "supply", "contractor",
    "contracting", "commercial", "residential", "industrial", "group", "enterprise", "equipment",
    "repair", "installation", "professional", "general", "specialty",
}
_STOP = {"the", "a", "an", "and", "of", "for", "by", "in", "at", "usa", "us", "ll"} | cleanup._LEGAL_SUFFIXES
_STATE_WORDS = {s for s in cleanup._STATES if " " not in s}  # not "south", "new" or "west"
_NUMBERS = {"one": "1", "two": "2", "three": "3", "four": "4", "five": "5"}
_FUZZY = 0.7  # Trust/Trusted, Joe/Jose, Vazquez/Vasquez; not Rite/Right or Star/Rock


def _singular(t: str) -> str:
    return t[:-1] if len(t) > 3 and t.endswith("s") and not t.endswith("ss") else t


def name_tokens(name: Optional[str]) -> list[str]:
    """Lower-case words with numbers, plurals and spaced initials evened out
    ("A-1", "A One" -> "a1"; "H & H", "H H" -> "hh")."""
    s = re.sub(r"['’`]", "", (name or "").lower()).replace("&", " ")
    raw = [_NUMBERS.get(t, t) for t in re.findall(r"[a-z0-9]+", s)]
    out: list[str] = []
    run = ""
    for t in raw + [""]:
        if len(t) == 1:
            run += t
            continue
        if run:
            out.append(run)
            run = ""
        if t:
            out.append(_singular(t))
    return [t for t in out if t not in _STOP]


def compare_names(
    a: Optional[str], b: Optional[str], places: Iterable[Optional[str]] = (), truncated: bool = False
) -> str:
    """same / close / different, on the words that identify the company. `places`
    are city names to ignore ("... of Houston"). `truncated`: `a` was cut off at
    30 characters, so its last word may be a fragment."""
    ignore = TRADE_WORDS | _STATE_WORDS | {"tx"} | {t for p in places for t in name_tokens(p)}
    ta, tb = name_tokens(a), name_tokens(b)
    if truncated and ta and not any(t.startswith(ta[-1]) for t in tb):
        ta = ta[:-1] or ta
    elif truncated and ta:
        ta = ta[:-1] + [next(t for t in tb if t.startswith(ta[-1]))]
    da, db = [t for t in ta if t not in ignore], [t for t in tb if t not in ignore]
    if not da or not db:
        # Nothing but trade/place words on one side ("Houston Roofing"): too
        # common to call the same, whatever the wording.
        return CLOSE if ta and set(ta) == set(tb) else DIFFERENT
    if set(da) == set(db) or "".join(da) == "".join(db):
        return SAME
    if set(da) <= set(db) or set(db) <= set(da):
        return CLOSE
    ua, ub = [t for t in da if t not in db], [t for t in db if t not in da]
    if len(ua) == len(ub) and all(
        max(difflib.SequenceMatcher(None, x, y).ratio() for y in ub) >= _FUZZY for x in ua
    ):
        return CLOSE
    return DIFFERENT


def best_name(names: Iterable[Optional[str]], other: Optional[str], places=(), truncated: bool = False) -> str:
    """Best verdict of several known names for one company against `other`. Only
    the first (the VIO name) can be a truncated one."""
    order = {SAME: 2, CLOSE: 1, DIFFERENT: 0}
    best = DIFFERENT
    for i, n in enumerate(names):
        if n:
            v = compare_names(n, other, places, truncated and i == 0)
            best = v if order[v] > order[best] else best
    return best


def website_name(names: Iterable[Optional[str]], site: Any, places=(), truncated: bool = False) -> str:
    """The name a company's website uses, ready to store, or "" when it isn't
    clearly the same company as the names we know."""
    out = public_name(str(site or ""))
    return "" if out and best_name(names, out, places, truncated) == DIFFERENT else out


def public_name(raw: Optional[str]) -> str:
    """A website/Google name as we store it: legal suffix off, the owner's own
    capitals kept ("HHH Roofing"), all-caps and all-lower names title-cased."""
    s = cleanup.collapse_ws(raw or "")
    toks = s.replace(",", " ").split()
    while len(toks) > 1 and toks[-1].strip(".").lower() in cleanup._LEGAL_SUFFIXES:
        toks.pop()
    if s.isupper() or s.islower():
        toks = [t if s.isupper() and len(t) <= 3 else cleanup.titlecase_name(t) for t in toks]
    return " ".join(toks)


# ── addresses ────────────────────────────────────────────────────────────────
_STATE_ZIP = re.compile(r"^([A-Z]{2})(?:\s+(\d{5})(?:-\d{4})?)?$")
_DIRECTION = {"n", "s", "e", "w", "ne", "nw", "se", "sw", "north", "south", "east", "west"}


def parse_address(formatted: Optional[str]) -> dict[str, str]:
    """Google's one-line address as our fields. Read from the state backwards, so
    a suite after the street isn't taken for the city, and a service-area listing
    ("Houston, TX, USA") gets no street."""
    out = {"street": "", "unit": "", "city": "", "state": "", "zip5": ""}
    parts = [p.strip() for p in (formatted or "").split(",") if p.strip()]
    for i in range(len(parts) - 1, -1, -1):
        m = _STATE_ZIP.match(parts[i])
        if not m:
            continue
        out["state"], out["zip5"] = m.group(1), m.group(2) or ""
        out["city"] = parts[i - 1] if i >= 1 else ""
        if i >= 2:
            # A PO box may be its own part ("PO Box 5, 12 Oak St, ..."); drop it first.
            lines = [s for s in (cleanup.strip_po_box(p) for p in parts[:i - 1]) if s]
            if lines:
                out["street"], out["unit"] = lines[0], " ".join(lines[1:])
        break
    return out


def _street_key(street: Optional[str]) -> tuple[str, str]:
    toks = re.findall(r"[a-z0-9]+", (street or "").lower())
    if not toks or not toks[0][0].isdigit():
        return "", ""
    return toks[0], next((t for t in toks[1:] if t not in _DIRECTION), "")


def same_street(a: Optional[str], b: Optional[str]) -> bool:
    """Same house number and first street word (suffix and direction ignored)."""
    ka, kb = _street_key(a), _street_key(b)
    return bool(ka[0]) and bool(ka[1]) and ka == kb


# ── trade ────────────────────────────────────────────────────────────────────
# Only Google types that name one trade. general_contractor, store, contractor
# and the like say too little to set or contradict an industry.
TYPE_INDUSTRY = {
    "roofing_contractor": "Roofing",
    "plumber": "Plumbing HVAC", "hvac_contractor": "Plumbing HVAC",
    "electrician": "Electrician",
    "painter": "Painting",
    "landscaper": "Landscaping", "lawn_care_service": "Landscaping", "garden_center": "Landscaping",
    "car_repair": "Auto Repair & Services", "auto_repair_shop": "Auto Repair & Services",
    "car_wash": "Auto Repair & Services", "tire_shop": "Auto Repair & Services",
    "car_dealer": "Auto Dealers", "auto_parts_store": "Auto Parts Stores",
    "real_estate_agency": "Real Estate",
    "restaurant": "Restaurants & Food Service", "bar": "Restaurants & Food Service",
    "cafe": "Restaurants & Food Service", "bakery": "Restaurants & Food Service",
    "lodging": "Hospitality & Lodging", "hotel": "Hospitality & Lodging",
    "beauty_salon": "Personal Services", "hair_care": "Personal Services", "hair_salon": "Personal Services",
    "doctor": "Healthcare", "dentist": "Healthcare", "hospital": "Healthcare", "pharmacy": "Healthcare",
    "medical_lab": "Healthcare",
    "school": "Education", "church": "Nonprofits & Organizations",
    "lawyer": "Professional Services", "accounting": "Professional Services",
    "insurance_agency": "Professional Services",
    "car_rental": "Vehicle Leasing & Rental", "moving_company": "Transportation & Logistics",
    "supermarket": "Food & Grocery Retail", "grocery_store": "Food & Grocery Retail",
    "convenience_store": "Food & Grocery Retail",
    "pest_control_service": "Pest Control",
}


# The start of a word that names the trade ("Ibarra's Roofing"), for a listing whose
# Google types are too general to say.
_NAME_STEMS = {
    "Roofing": ("roof", "gutter"), "Plumbing HVAC": ("plumb", "hvac", "heating", "cooling"),
    "Electrician": ("electric",), "Painting": ("paint",), "Landscaping": ("landscap", "lawn"),
    "Pest Control": ("pest", "exterminat"),
}


def name_says(names: Iterable[Optional[str]], industry: Optional[str]) -> bool:
    """One of the names says the company is in this industry."""
    stems = _NAME_STEMS.get(industry or "", ())
    return bool(stems) and any(t.startswith(stems) for n in names for t in name_tokens(n))


def type_industries(types: Iterable[str]) -> list[str]:
    """Industries a listing's Google types name, first type first."""
    return list(dict.fromkeys(TYPE_INDUSTRY[t] for t in types if t in TYPE_INDUSTRY))


# ── choosing ─────────────────────────────────────────────────────────────────
@dataclass
class Match:
    decision: str = REJECT
    name: str = DIFFERENT
    support: list[str] = field(default_factory=list)
    reason: str = "no_listing"  # why it needs review ("" when accepted)
    fill: bool = False  # use the listing's details on the record
    place: Any = None  # the PlaceResult: matched, or (on a reject) the nearest suggestion

    @property
    def strong(self) -> bool:
        return "phone" in self.support or "street" in self.support


def support_for(vio: dict[str, Any], place: Any) -> list[str]:
    """What besides the name agrees between the registration and a listing."""
    addr = parse_address(place.formatted_address)
    out = []
    phone = cleanup.normalize_phone(place.phone)
    if phone and phone == cleanup.normalize_phone(vio.get("phone")):
        out.append("phone")
    if same_street(vio.get("street"), addr["street"]):
        out.append("street")
    if vio.get("zip5") and vio["zip5"] == addr["zip5"]:
        out.append("zip")
    if vio.get("city") and vio["city"].strip().lower() == addr["city"].lower():
        out.append("city")
    return out


def _judge(vio: dict[str, Any], place: Any, truncated: bool) -> Match:
    name = compare_names(vio.get("name"), place.name, (vio.get("city"), parse_address(place.formatted_address)["city"]),
                         truncated)
    m = Match(name=name, support=support_for(vio, place), place=place)
    if name == DIFFERENT:
        return m
    if m.strong or (name == SAME and m.support):
        m.decision, m.reason, m.fill = ACCEPT, "", True
    else:
        m.decision, m.fill = REVIEW, name == SAME
        m.reason = "name_only" if name == SAME else "close_name"
    trades = type_industries(place.types)
    if trades and vio.get("industry") and vio["industry"] not in trades:
        m.decision, m.reason, m.fill = REVIEW, "different_trade", name == SAME and m.strong
    if place.business_status == "CLOSED_PERMANENTLY":
        m.decision, m.reason = REVIEW, "closed"
    return m


def _rank(m: Match) -> tuple:
    return (
        {ACCEPT: 2, REVIEW: 1, REJECT: 0}[m.decision],
        "street" in m.support, "phone" in m.support,
        {SAME: 2, CLOSE: 1, DIFFERENT: 0}[m.name],
        "zip" in m.support, "city" in m.support,
    )


def choose(vio: dict[str, Any], places: Iterable[Any], truncated: bool = False) -> Match:
    """The best listing among ALL of Google's results for one registration.
    `vio`: name, street, city, zip5, phone, industry. Two different companies
    that both share the name and only the area can't be told apart: review."""
    seen: dict[str, Match] = {}
    for p in places:
        if p.place_id not in seen:
            seen[p.place_id] = _judge(vio, p, truncated)
    if not seen:
        return Match()
    ranked = sorted(seen.values(), key=_rank, reverse=True)  # stable: Google's order breaks ties
    best = ranked[0]
    if best.decision == ACCEPT and not best.strong:
        phone = cleanup.normalize_phone(best.place.phone)
        for other in ranked[1:]:
            if _rank(other) != _rank(best):
                break
            if cleanup.normalize_phone(other.place.phone) != phone:
                best.decision, best.reason = REVIEW, "several_listings"
                break
    return best


def snapshot(place: Any) -> dict[str, Any]:
    """The listing as stored on the record and shown on the review card."""
    return {
        **parse_address(place.formatted_address),
        "name": public_name(place.name),
        "phone": cleanup.normalize_phone(place.phone) or "",
        "website": place.website or "",
        "place_id": place.place_id,
        "lat": place.lat, "lng": place.lng,
        "review_count": place.review_count,
        "types": list(place.types),
    }


# ── is it confirmed? ─────────────────────────────────────────────────────────
def open_questions(
    match: dict[str, Any], website: Optional[str], website_status: Optional[str], industry: dict[str, Any],
) -> list[dict[str, Any]]:
    """What a person still has to settle before a VIO company counts as
    confirmed; [] = confirmed. Confirmed is earned: an accepted listing, a
    readable website that matches, and an industry the run asked for. No website
    always means review: Google often just doesn't list the one they have.
    `name_only` and `blocked` websites already have their own review item."""
    out: list[dict[str, Any]] = []
    if match.get("decision") != ACCEPT:
        out.append({"kind": "listing", "reason": match.get("reason") or "no_listing",
                    "support": match.get("support") or [], "filled": bool(match.get("fill")),
                    "listing": match.get("listing")})
    if website and not cleanup.root_domain(website):
        out.append({"kind": "website", "reason": "social_only", "root_domain": website})
    elif website:
        if website_status == "rejected":
            out.append({"kind": "website", "reason": "site_rejected", "root_domain": cleanup.root_domain(website)})
        elif website_status not in ("verified", "name_only", "blocked"):
            out.append({"kind": "website", "reason": "site_unreachable", "root_domain": cleanup.root_domain(website)})
    elif match.get("decision") == ACCEPT:  # otherwise the listing item already says to look it up
        out.append({"kind": "website", "reason": "no_website"})
    if industry.get("reason"):
        out.append({"kind": "industry", **industry})
    return out


def site_mismatch(members: list[dict[str, Any]]) -> Optional[dict[str, Any]]:
    """The review question for a local search company whose website goes by a
    different name, or None. `members`: its source records that carry that
    website; one that matches it settles the question. A name check that already
    asked for review has its own item."""
    checks = [(m, (m["secondary_values"] or {}).get("site_check") or {}) for m in members]
    if any(m["website_status"] != "rejected" and c.get("outcome") != "name_differs" for m, c in checks):
        return None
    for m, c in checks:
        if c.get("outcome") in ("fail", "name_differs"):
            return {
                "kind": "website", "reason": "site_rejected", "root_domain": m["root_domain"],
                "google_name": c.get("google_name"), "site_name": c.get("site_name"),
                "site_names": c.get("site_names") or [], "has_signal": bool(c.get("has_signal")),
            }
    return None


def settle_industry(
    vio: Optional[str], site: Optional[dict[str, Any]], google: list[str], selected: set[str], known: set[str],
    names: Iterable[Optional[str]] = (),
) -> dict[str, Any]:
    """Industry from the website, then Google, then VIO. A general construction
    business that also does the trade we already have keeps it; one whose main
    work is another trade doesn't (an HVAC company that also roofs is HVAC). A VIO
    industry nothing else supports (its codes lump sheet metal shops in with
    roofers) is left for review; a company name that says the trade is support.
    Returns {value, source, reason}; reason "" = settled."""
    site = site or {}
    primary = site.get("primary") if site.get("primary") in known else None
    also = [i for i in (site.get("also") or []) if i in known]
    vio = vio if vio in known else None
    wanted = [i for i in ([vio] if vio else []) + sorted(selected) if i]

    def pick(offered: list[str], source: str) -> dict[str, Any]:
        value = next((w for w in wanted if w in offered), offered[0])
        ok = value == vio or value in selected or (not selected and not vio)
        return {"value": value, "source": source, "reason": "" if ok else "industry_differs"}

    if primary:
        return pick([primary, *(also if primary.startswith("Construction") else [])], "website")
    if google:
        return pick(google, "google")
    if not vio:
        return {"value": None, "source": "vio", "reason": "industry_unknown"}
    return {"value": vio, "source": "vio", "reason": "" if name_says(names, vio) else "industry_unsupported"}
