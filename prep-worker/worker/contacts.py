"""SH-9 contact helpers: pure people-list logic (no DB, no network).

The extract_contacts stage handler (handlers.py) runs the two AI passes; these
helpers handle the deterministic post-processing: the copyright-age downgrade,
the suggested-decision-maker rule, and merging people (email, then name).
"""

from __future__ import annotations

import re
from typing import Optional

# current_status, strongest → weakest. "Moving down one level" steps left.
_LEVELS = ["historical", "unclear", "current"]

DECISION_ROLES = {"owner", "executive", "fleet_or_operations", "purchasing"}

# A review/testimonial author is not a company contact. The AI is told to omit
# them and to tag any it is unsure about as role_category "customer_or_reviewer";
# this is the deterministic backstop for names that still slip through.
_REVIEWER_ROLES = {"customer", "reviewer", "testimonial", "customer_or_reviewer", "client"}
# Generic words that mark a placeholder/testimonial "name" rather than a person.
_NONPERSON_WORDS = {
    "homeowner", "home", "owner", "customer", "client", "reviewer", "review",
    "resident", "anonymous", "verified", "buyer", "user", "guest", "member",
    "testimonial", "local", "satisfied", "happy", "google", "yelp", "facebook",
}


def is_reviewer_person(p: dict) -> bool:
    """True when a "person" is really a review/testimonial author — by the AI's
    role tag, or because the only name words are generic placeholders
    ("Local Homeowner", "Satisfied Customer", "Anonymous")."""
    role = (p.get("role_category") or "").strip().lower()
    if role in _REVIEWER_ROLES:
        return True
    words = [w for w in (
        (p.get("first_name") or "").split() + (p.get("last_name") or "").split()
    )]
    norm = [re.sub(r"[^a-z]", "", w.lower()) for w in words]
    norm = [w for w in norm if w]
    if norm and all(w in _NONPERSON_WORDS for w in norm):
        return True
    return False


def drop_reviewer_names(people: list[dict]) -> list[dict]:
    """Remove review/testimonial authors from an extracted people list."""
    return [p for p in people if not is_reviewer_person(p)]


def _name_matches_local(first: str, last: str, local: str) -> bool:
    lp = re.sub(r"[^a-z0-9]", "", local.lower())
    fn = re.sub(r"[^a-z]", "", (first or "").lower())
    ln = re.sub(r"[^a-z]", "", (last or "").lower())
    if fn and ln:
        if fn in lp and ln in lp:
            return True
        if lp in (fn + ln, ln + fn, fn[0] + ln, fn + ln[0]):  # jsmith / smithj / johns
            return True
    if fn and len(fn) >= 3 and lp == fn:
        return True
    if ln and len(ln) >= 3 and lp == ln:
        return True
    return False


def assign_emails(people: list[dict], emails: list[str], site_domain: str | None = None) -> list[dict]:
    """Attach a page email to a person who has none: first by matching the email's
    local-part to the person's name (any domain — a small shop's gmail still
    counts), then — if exactly one person still lacks an email and exactly one
    email is unused — attach that one. Free-mail addresses are kept in the list,
    but the single/single backstop only auto-attaches an email on the site's own
    domain, so a stray vendor/free-mail address is never pinned to a person.
    Never overwrites an email already set."""
    if not emails or not people:
        return people
    sd = (site_domain or "").strip().lower()
    # Prefer the business's own domain in both passes.
    if sd:
        emails = sorted(emails, key=lambda e: 0 if e.split("@", 1)[1] == sd else 1)
    used = {(p.get("email") or "").strip().lower() for p in people if p.get("email")}
    for p in people:
        if p.get("email"):
            continue
        for e in emails:
            if e in used:
                continue
            if _name_matches_local(p.get("first_name") or "", p.get("last_name") or "", e.split("@", 1)[0]):
                p["email"] = e
                used.add(e)
                break
    no_email = [p for p in people if not p.get("email")]
    unused = [e for e in emails if e not in used]
    if sd:
        unused = [e for e in unused if e.split("@", 1)[1] == sd]  # backstop: same-domain only
    if len(no_email) == 1 and len(unused) == 1:
        no_email[0]["email"] = unused[0]
    return people

_COPYRIGHT_YEAR = re.compile(
    r"(?:©|&copy;|copyright)[^0-9]{0,15}((?:19|20)\d{2})(?:\s*[-–—]\s*((?:19|20)\d{2}))?",
    re.IGNORECASE,
)


def newest_copyright_year(text: str) -> Optional[int]:
    years: list[int] = []
    for m in _COPYRIGHT_YEAR.finditer(text or ""):
        years.append(int(m.group(1)))
        if m.group(2):
            years.append(int(m.group(2)))
    return max(years) if years else None


def downgrade(status: str) -> str:
    try:
        i = _LEVELS.index(status)
    except ValueError:
        return "unclear"
    return _LEVELS[max(0, i - 1)]


def apply_copyright_downgrade(
    people: list[dict], newest_year: Optional[int], run_year: int, max_age: int = 3
) -> list[dict]:
    """If the page's newest copyright year is more than max_age years old, every
    person from it moves down one level."""
    if newest_year is None or (run_year - newest_year) <= max_age:
        return people
    return [{**p, "current_status": downgrade(p.get("current_status") or "unclear")} for p in people]


def is_suggested_decision_maker(role_category: Optional[str], current_status: Optional[str]) -> bool:
    return current_status == "current" and (role_category or "") in DECISION_ROLES


def _key(p: dict):
    email = (p.get("email") or "").strip().lower()
    if email:
        return ("email", email)
    first = (p.get("first_name") or "").strip().lower()
    last = (p.get("last_name") or "").strip().lower()
    if first or last:
        return ("name", (first, last))
    return None


def merge_people(people: list[dict]) -> list[dict]:
    """Dedup on email, then first+last name. Fields fill in from later duplicates
    without overwriting values already set. People with neither email nor name are
    dropped."""
    out: dict = {}
    order: list = []
    for p in people:
        k = _key(p)
        if k is None:
            continue
        if k not in out:
            out[k] = dict(p)
            order.append(k)
        else:
            for f, v in p.items():
                if v and not out[k].get(f):
                    out[k][f] = v
    return [out[k] for k in order]
