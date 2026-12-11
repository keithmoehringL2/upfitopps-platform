"""SH-7 name check: pure site-name extraction, normalization, scoring and bands.

No DB, no network. The name_check stage handler (handlers.py) collects the site
names from the cached home-page HTML, scores them against the record name, and
acts on the band (pass / AI check / fail). Generic trade words are down-weighted;
abbreviations are expanded from the versioned name-words list.
"""

from __future__ import annotations

import re
from html import unescape
from typing import Optional

from .cleanup import collapse_ws

# Legal-ish tokens and stop words dropped before matching.
_DROP = {
    "the", "a", "an", "of", "and", "&",
    "inc", "incorporated", "llc", "llp", "ltd", "limited", "co", "corp",
    "corporation", "company", "pllc", "pc", "lp", "plc", "pa",
}

# Generic trade words count for little (PRD SH-7 step 2). Distinctive = tokens
# left after removing these.
DEFAULT_GENERIC_WORDS = {
    "plumbing", "plumbers", "plumber", "heating", "cooling", "hvac", "air",
    "conditioning", "electric", "electrical", "electricians", "mechanical",
    "services", "service", "contracting", "contractors", "contractor",
    "solutions", "systems", "supply", "equipment", "repair", "installation",
    "commercial", "residential", "industrial", "group", "enterprises",
}


# ── site name extraction ─────────────────────────────────────────────────────
_TITLE_SEP = re.compile(r"\s*[|\-–—:·»]\s*")


def extract_site_names(html: str) -> list[str]:
    """Candidate business names from a page: schema.org name, og:site_name, the
    title (first segment), H1, logo img alt, and the footer copyright line."""
    names: list[str] = []

    def add(v: Optional[str]) -> None:
        if v:
            v = collapse_ws(unescape(re.sub(r"<[^>]+>", " ", v)))
            if v and v.lower() not in {"home", "welcome"}:
                names.append(v)

    for m in re.finditer(r'"name"\s*:\s*"([^"]{1,120})"', html):  # schema.org / ld+json
        add(m.group(1))
    m = re.search(r'<meta[^>]+property=["\']og:site_name["\'][^>]+content=["\']([^"\']+)["\']', html, re.I)
    if m:
        add(m.group(1))
    m = re.search(r"<title[^>]*>(.*?)</title>", html, re.I | re.S)
    if m:
        add(_TITLE_SEP.split(collapse_ws(m.group(1)))[0])
    m = re.search(r"<h1[^>]*>(.*?)</h1>", html, re.I | re.S)
    if m:
        add(m.group(1))
    for m in re.finditer(r"<img[^>]+>", html, re.I):
        tag = m.group(0)
        if re.search(r'(class|id|src|alt)=["\'][^"\']*logo', tag, re.I):
            a = re.search(r'alt=["\']([^"\']+)["\']', tag, re.I)
            if a:
                add(a.group(1))
    for m in re.finditer(r"(?:©|&copy;|copyright)\s*(?:\d{4}(?:\s*[-–]\s*\d{4})?)?\s*([A-Za-z0-9&'.,\- ]{2,60})", html, re.I):
        add(m.group(1))

    # de-dupe, preserve order
    seen: set[str] = set()
    out: list[str] = []
    for n in names:
        k = n.lower()
        if k not in seen:
            seen.add(k)
            out.append(n)
    return out


# ── normalization + scoring ──────────────────────────────────────────────────
def _tokens(name: str, abbrev: dict[str, str]) -> list[str]:
    out: list[str] = []
    for t in re.split(r"[^a-z0-9]+", name.lower()):
        if not t or t in _DROP:
            continue
        out.append(abbrev.get(t, t))
    return out


def normalize(name: str, abbrev: dict[str, str], generic: set[str]) -> tuple[set[str], set[str]]:
    """Return (distinctive_tokens, all_tokens)."""
    toks = set(_tokens(name, abbrev))
    return toks - generic, toks


def _initials_match(a_all: set[str], b_all: set[str]) -> bool:
    """One side a single acronym token == the initials of the other side."""
    for one, other in ((a_all, b_all), (b_all, a_all)):
        if len(one) == 1:
            tok = next(iter(one))
            if 2 <= len(tok) <= 5 and len(other) >= 2:
                initials = "".join(sorted(w[0] for w in other))
                if "".join(sorted(tok)) == initials:
                    return True
    return False


def score_names(
    a: str, b: str, abbrev: dict[str, str], generic: set[str]
) -> tuple[float, bool]:
    """Best similarity in [0,1] and whether a distinctive word matched."""
    da, aa = normalize(a, abbrev, generic)
    db, ab = normalize(b, abbrev, generic)
    if not aa or not ab:
        return 0.0, False
    if aa == ab:
        return 1.0, bool(da & db) or bool(da) or bool(db)

    inter, union = aa & ab, aa | ab
    score = len(inter) / len(union)
    distinctive_match = bool(da & db)

    if da and db and (da <= db or db <= da):
        score = max(score, 0.9)
    elif distinctive_match:
        score = max(score, 0.6 + 0.3 * (len(da & db) / max(len(da), len(db))))
    if _initials_match(aa, ab):
        score = max(score, 0.7)
    return min(score, 1.0), distinctive_match


def name_band(score: float, distinctive_match: bool, has_signal: bool) -> str:
    """SH-7 bands → pass | ai | fail.
    pass: >= 0.90, or a distinctive-word match backed by phone/address on site.
    ai:   0.60–0.89, or a distinctive match without a site signal.
    fail: < 0.60 with no distinctive overlap."""
    if score >= 0.9:
        return "pass"
    if distinctive_match and has_signal and score >= 0.6:
        return "pass"
    if score >= 0.6 or distinctive_match:
        return "ai"
    return "fail"


def is_truncated(raw_name: str) -> bool:
    """VP-6: a registration name of exactly 30 chars is treated as cut off."""
    return len(raw_name.strip()) == 30


def best_name_match(
    record_name: str,
    site_names: list[str],
    abbrev: dict[str, str],
    generic: set[str],
) -> tuple[float, bool, Optional[str]]:
    """Score the record name against every site name; return the best
    (score, distinctive_match, matched_site_name)."""
    best = (0.0, False, None)
    for sn in site_names:
        s, d = score_names(record_name, sn, abbrev, generic)
        if s > best[0]:
            best = (s, d, sn)
    return best
