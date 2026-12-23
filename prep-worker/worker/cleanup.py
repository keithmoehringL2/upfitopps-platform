"""SH-2 clean-up: pure normalization helpers (no DB, no network, stdlib only).

Names, addresses, phones, domains, emails and industry labels. The clean_up
stage handler (handlers.py) loads the versioned reference lists and applies these
to a run's source records. Address DISPLAY keeps USPS-style abbreviations and is
title-cased, with directionals and the state left uppercase (per the decisions).

Pragmatic by design: phone/domain parsing is US-centric stdlib. libphonenumber,
usaddress and the public-suffix list (tldextract) are the later upgrades — they
slot in behind these same function signatures.
"""

from __future__ import annotations

import re
from typing import Optional

# ── names ────────────────────────────────────────────────────────────────────
_LEGAL_SUFFIXES = {
    "inc", "incorporated", "llc", "llp", "ltd", "limited", "co", "corp",
    "corporation", "company", "pllc", "pc", "lp", "plc", "pa",
}

_WS = re.compile(r"\s+")


def collapse_ws(s: str) -> str:
    return _WS.sub(" ", s.strip())


def _titlecase_word(w: str) -> str:
    # Keep tokens with digits lowercased after the number (1ST -> 1st, 200 -> 200).
    if any(ch.isdigit() for ch in w):
        return w.lower()
    # Lowercase, then capitalize the first letter and letters after a hyphen or
    # slash — NOT after an apostrophe, so "joe's" -> "Joe's", "jean-luc" -> "Jean-Luc".
    lw = w.lower()
    return re.sub(r"(^|[-/])([a-z])", lambda m: m.group(1) + m.group(2).upper(), lw)


def titlecase_name(s: str) -> str:
    return " ".join(_titlecase_word(w) for w in s.split(" "))


def normalize_name(raw: Optional[str]) -> str:
    """Trim, keep only Y in "X dba Y", drop trailing legal suffixes, title-case."""
    if not raw:
        return ""
    s = collapse_ws(raw)
    # "X dba Y" / "d/b/a" → keep Y.
    parts = re.split(r"\s+(?:dba|d/b/a|d\.?b\.?a\.?)\s+", s, flags=re.IGNORECASE)
    if len(parts) > 1:
        s = parts[-1].strip()
    # Drop trailing legal suffixes (one or more, possibly comma-separated).
    tokens = s.replace(",", " ").split()
    while tokens and tokens[-1].strip(".").lower() in _LEGAL_SUFFIXES:
        tokens.pop()
    s = " ".join(tokens) if tokens else s
    return titlecase_name(s)


# ── people ───────────────────────────────────────────────────────────────────
_GENERATIONS = {"II", "III", "IV"}
_TITLE_ACRONYMS = {"CEO", "CFO", "COO", "CTO", "CIO", "VP", "SVP", "EVP", "AVP", "GM", "HR", "IT", "LLC"}
_TITLE_SMALL = {"of", "and", "the", "for"}


def person_name(raw: Optional[str], first: bool = False) -> str:
    """Proper case for a person's name typed in capitals: MCDONALD -> McDonald,
    O'BRIEN -> O'Brien, ESCOBAR-SMITH -> Escobar-Smith. A first name that is
    really initials stays in capitals (AJ, JD). MAC names aren't split (MACIAS).
    A name that already has lowercase letters is left as typed."""
    s = collapse_ws(raw or "")
    if s != s.upper():
        return s

    def part(w: str) -> str:
        if w in _GENERATIONS:
            return w
        if first and len(w) == 2 and w.isalpha() and (w[1] == "J" or not set(w) & set("AEIOUY")):
            return w
        t = w.capitalize()
        t = re.sub(r"^Mc([a-z]{2,})", lambda m: "Mc" + m[1].capitalize(), t)
        return re.sub(r"^([OD]['’])([a-z])", lambda m: m[1] + m[2].upper(), t)

    return "".join(part(w) if w[:1].isalpha() else w for w in re.split(r"([ \-])", s))


def person_title(raw: Optional[str]) -> str:
    """Proper case for a job title typed in capitals: CHIEF EXECUTIVE OFFICER ->
    Chief Executive Officer, PRESIDENT/CEO -> President/CEO."""
    s = collapse_ws(raw or "")
    if s != s.upper():
        return s
    out = []
    for i, w in enumerate(re.split(r"([ /\-])", s)):
        low = w.lower()
        out.append(w if w in _TITLE_ACRONYMS else low if i and low in _TITLE_SMALL else w.capitalize())
    return "".join(out)


# ── addresses ────────────────────────────────────────────────────────────────
_DIRECTIONALS = {"N", "S", "E", "W", "NE", "NW", "SE", "SW"}

_STATES = {
    "alabama": "AL", "alaska": "AK", "arizona": "AZ", "arkansas": "AR", "california": "CA",
    "colorado": "CO", "connecticut": "CT", "delaware": "DE", "florida": "FL", "georgia": "GA",
    "hawaii": "HI", "idaho": "ID", "illinois": "IL", "indiana": "IN", "iowa": "IA",
    "kansas": "KS", "kentucky": "KY", "louisiana": "LA", "maine": "ME", "maryland": "MD",
    "massachusetts": "MA", "michigan": "MI", "minnesota": "MN", "mississippi": "MS", "missouri": "MO",
    "montana": "MT", "nebraska": "NE", "nevada": "NV", "new hampshire": "NH", "new jersey": "NJ",
    "new mexico": "NM", "new york": "NY", "north carolina": "NC", "north dakota": "ND", "ohio": "OH",
    "oklahoma": "OK", "oregon": "OR", "pennsylvania": "PA", "rhode island": "RI", "south carolina": "SC",
    "south dakota": "SD", "tennessee": "TN", "texas": "TX", "utah": "UT", "vermont": "VT",
    "virginia": "VA", "washington": "WA", "west virginia": "WV", "wisconsin": "WI", "wyoming": "WY",
    "district of columbia": "DC",
}
_STATE_ABBRS = set(_STATES.values())


# "PO Box 12", "P.O. Box 12", "P O Drawer 7", "POB 12", "PO B 12", "Post Office Box 12".
# A bare "Box 12" counts only at the start of the line ("RR 2 Box 45" is a real
# place; so is "Box Elder Rd"). Keep in step with lib/prep/po-box.ts.
_PO_BOX = re.compile(
    r"(?:\b(?:p\.?\s*o\.?\s*(?:box|drawer)|post\s+office\s+(?:box|drawer)|postal\s+box)\b"
    r"|\b(?:p\.?\s*o\.?\s*b|pob)\b(?=\.?\s*#?\s*\d)|^\s*box\b(?=\s*#?\s*\d))"
    r"\.?\s*(?:(?:no\.?|number|#)\s*)?(?:[a-z]{0,2}-?\d[\w-]*|[a-z]\b(?!\.))?",
    re.I,
)


def strip_po_box(street: Optional[str]) -> str:
    """The street line without any PO box: "89 Curtis Dr PO Box 50" → "89 Curtis Dr",
    and "" when the box was all there was. Nobody can visit a PO box, so one is
    never part of an address."""
    s = collapse_ws(street or "")
    m = _PO_BOX.search(s)
    if not m:
        return s
    before = s[: m.start()].strip(" ,;:/&|-(")
    after = s[m.end():].strip(" ,;:/&|-)")
    # Text after the box is a street only when it starts with a house number.
    after = strip_po_box(after) if after[:1].isdigit() else ""
    return ", ".join(p for p in (before, after) if p)


def titlecase_address(street: Optional[str]) -> str:
    """Title-case a street line, KEEPING abbreviations and leaving directionals
    (N/S/E/W/NE/NW/SE/SW) uppercase. State/city/zip are separate fields."""
    if not street:
        return ""
    out = []
    for tok in collapse_ws(street).split(" "):
        if tok.upper() in _DIRECTIONALS:
            out.append(tok.upper())
        else:
            out.append(_titlecase_word(tok))
    return " ".join(out)


def normalize_state(raw: Optional[str]) -> str:
    """Return the 2-letter uppercase state, mapping full names."""
    if not raw:
        return ""
    s = collapse_ws(raw).lower()
    if s.upper() in _STATE_ABBRS:
        return s.upper()
    return _STATES.get(s, raw.strip().upper()[:2])


def normalize_zip(raw: Optional[str]) -> str:
    """ZIP5 (digits only, first 5)."""
    if not raw:
        return ""
    digits = re.sub(r"\D", "", raw)
    return digits[:5]


# ── phones ───────────────────────────────────────────────────────────────────
def normalize_phone(raw: Optional[str]) -> Optional[str]:
    """US phone → E.164 (+1XXXXXXXXXX). Returns None if it can't be a US number."""
    if not raw:
        return None
    digits = re.sub(r"\D", "", raw)
    if len(digits) == 11 and digits.startswith("1"):
        digits = digits[1:]
    if len(digits) != 10:
        return None
    if digits[0] in "01" or digits[3] in "01":  # invalid NANP area/exchange start
        return None
    return "+1" + digits


# ── domains / websites ───────────────────────────────────────────────────────
# Social / directory hosts that are never a business's own domain.
_NON_BUSINESS_DOMAINS = {
    "facebook.com", "fb.com", "m.facebook.com", "instagram.com", "twitter.com", "x.com",
    "linkedin.com", "yelp.com", "yellowpages.com", "yp.com", "google.com", "maps.google.com",
    "goo.gl", "bbb.org", "angi.com", "angieslist.com", "thumbtack.com", "nextdoor.com",
    "foursquare.com", "mapquest.com", "youtube.com", "youtu.be", "tiktok.com", "pinterest.com",
    "indeed.com", "glassdoor.com", "manta.com", "chamberofcommerce.com", "superpages.com",
    "citysearch.com", "houzz.com", "homeadvisor.com", "wixsite.com", "squarespace.com",
}

# A few multi-label public suffixes (pragmatic; the PSL/tldextract is the upgrade).
_MULTI_SUFFIXES = {
    "co.uk", "org.uk", "me.uk", "com.au", "net.au", "org.au", "co.nz", "co.jp", "com.mx",
    "com.br", "co.za",
}


def root_domain(value: Optional[str]) -> Optional[str]:
    """Registrable root domain from a URL or email. None for blanks and for
    social/directory hosts (they don't count as a business website)."""
    if not value:
        return None
    s = value.strip().lower()
    if "@" in s:  # an email
        s = s.split("@", 1)[1]
    s = re.sub(r"^[a-z]+://", "", s)  # scheme
    s = s.split("/", 1)[0].split("?", 1)[0].split("#", 1)[0]  # path/query/frag
    s = s.split(":", 1)[0]  # port
    if s.startswith("www."):
        s = s[4:]
    if not s or "." not in s:
        return None
    labels = s.split(".")
    last2 = ".".join(labels[-2:])
    registrable = ".".join(labels[-3:]) if last2 in _MULTI_SUFFIXES and len(labels) >= 3 else last2
    if registrable in _NON_BUSINESS_DOMAINS or last2 in _NON_BUSINESS_DOMAINS:
        return None
    return registrable


# Site builders give a business its own page on a shared host: no domain of its
# own to match on, but still its website.
_BUILDER_HOSTS = ("wixsite.com", "squarespace.com", "sites.google.com")


def company_website(url: Optional[str]) -> str:
    """The URL when it can be a company's website, "" when it is a social or
    directory page (Facebook, YouTube, Yelp...). Keep in step with
    lib/prep/company-website.ts."""
    s = (url or "").strip()
    host = re.split(r"[/?#:]", re.sub(r"^[a-z]+://", "", s.lower()), maxsplit=1)[0]
    on = lambda d: host == d or host.endswith("." + d)
    if any(on(b) for b in _BUILDER_HOSTS):
        return s
    return "" if any(on(d) for d in _NON_BUSINESS_DOMAINS) else s


# ── emails ───────────────────────────────────────────────────────────────────
_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")

_GENERIC_LOCALS = {
    "info", "sales", "contact", "admin", "office", "support", "hello", "service",
    "help", "inquiries", "enquiries", "mail", "team", "marketing", "accounts",
    "billing", "hr", "jobs", "careers", "webmaster", "postmaster", "noreply", "no-reply",
}


def normalize_email(raw: Optional[str]) -> Optional[str]:
    """Lowercase + trim + basic validation. None if not a valid-looking email."""
    if not raw:
        return None
    s = raw.strip().lower()
    return s if _EMAIL_RE.match(s) else None


def email_local(email: str) -> str:
    return email.split("@", 1)[0] if "@" in email else email


def is_generic_inbox(email: Optional[str]) -> bool:
    if not email:
        return False
    return email_local(email.lower()) in _GENERIC_LOCALS


def is_free_mail(email_or_domain: Optional[str], free_mail_domains: set[str]) -> bool:
    if not email_or_domain:
        return False
    d = email_or_domain.lower()
    if "@" in d:
        d = d.split("@", 1)[1]
    return d in free_mail_domains


# ── website discovery (SH-4) ─────────────────────────────────────────────────
def pick_website(candidates: list[Optional[str]]) -> Optional[str]:
    """First candidate URL that yields a real (non-social/directory) root domain.
    Caller supplies candidates in SH-4 priority order: source URL → contact email
    domains (free-mail skipped) → Google listing → name+city search."""
    for c in candidates:
        if c and root_domain(c):
            return c
    return None


# ── address check outcome (SH-3) ─────────────────────────────────────────────
def classify_address(matched: bool, deliverable: bool) -> str:
    """Raw address-check outcome for a source record. The company-level
    identity_status later combines this with a backing Google listing or website
    (PRD: an address is 'confirmed' only when the check passes AND a current
    source backs it)."""
    if not matched:
        return "no_match"
    return "valid" if deliverable else "undeliverable"


def company_address_flag(
    street: Optional[str], zip5: Optional[str], members: list[tuple[Optional[str], Optional[str], Optional[str]]]
) -> Optional[str]:
    """Final address review flag for an assembled company. `members` are its source
    records as (street, zip5, address_status). The company's address passed only
    if a member with that same street and ZIP was checked 'valid'. Returns None
    when it passed, else the reason: 'missing' (no street), or the matching
    member's status ('no_match' / 'undeliverable'), or 'unchecked'."""
    key = lambda s: " ".join((s or "").lower().split())
    if not key(street):
        return "missing"
    same = [st for (s, z, st) in members if key(s) == key(street) and (z or "")[:5] == (zip5 or "")[:5]]
    if "valid" in same:
        return None
    for st in ("no_match", "undeliverable"):
        if st in same:
            return st
    return "unchecked"


# ── industry ─────────────────────────────────────────────────────────────────
def map_industry(
    label: Optional[str],
    industries: set[str],
    sic_to_industry: dict[str, str],
) -> Optional[str]:
    """Map a raw industry/SIC label to L2's single industry list. Returns the
    canonical industry, or None when unmapped (→ M2 review)."""
    if not label:
        return None
    s = label.strip()
    if s in industries:
        return s
    # case-insensitive industry match
    lower = {i.lower(): i for i in industries}
    if s.lower() in lower:
        return lower[s.lower()]
    # SIC description → industry (case-insensitive)
    sic_lower = {k.lower(): v for k, v in sic_to_industry.items()}
    return sic_lower.get(s.lower())
