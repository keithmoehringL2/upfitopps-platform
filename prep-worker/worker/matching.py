"""SH-10 / MG-3 record matching: pure scoring + clustering (no DB, no network).

score_match applies the appendix-B signal table to a pair of records and returns
(score, has_exact_key). match_band maps that to merge / review / separate, with
the hard rule that two confirmed addresses never merge. cluster_records unions
the auto-merge pairs within one run's records and reports the review-band pairs.
"""

from __future__ import annotations

import math
import re
from typing import Optional

from . import namecheck

# --- field normalizers -------------------------------------------------------

_NON_ALNUM = re.compile(r"[^a-z0-9]+")


def addr_key(street: Optional[str], zip5: Optional[str], unit: Optional[str], include_unit: bool) -> str:
    """Street + ZIP, normalized. Unit added only when the address check flagged a
    multi-unit building (include_unit)."""
    s = _NON_ALNUM.sub(" ", (street or "").lower()).strip()
    z = (zip5 or "").strip()[:5]
    key = f"{s}|{z}"
    if include_unit and unit:
        key += f"|{_NON_ALNUM.sub(' ', unit.lower()).strip()}"
    return key


def street_number_and_name(street: Optional[str]) -> tuple[str, str]:
    s = (street or "").strip()
    if not s:
        return "", ""
    m = re.match(r"\s*(\d+)\s+(.*)", s)
    if not m:
        return "", _NON_ALNUM.sub(" ", s.lower()).strip()
    return m.group(1), _NON_ALNUM.sub(" ", m.group(2).lower()).strip()


def haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


# --- scoring -----------------------------------------------------------------


def _verified(rec: dict) -> bool:
    return rec.get("website_status") == "verified"


def score_match(a: dict, b: dict, abbrev: dict, generic) -> tuple[float, bool]:
    """Return (score capped 0..100, has_exact_key). Records are dicts with keys:
    name, root_domain, website_status, place_id, phone, street, zip5, unit,
    multi_unit, lat, lng."""
    score = 0.0
    exact = False

    da, db = (a.get("root_domain") or ""), (b.get("root_domain") or "")
    same_domain = bool(da) and da == db
    if same_domain:
        shared_domain = bool(a.get("shared_domain") or b.get("shared_domain"))
        pts = 60.0 if (_verified(a) and _verified(b)) else 40.0  # name_only on either side
        if shared_domain:  # MG-4: a confirmed shared domain is weak — halved, not an exact key
            score += pts / 2
        else:
            score += pts
            if _verified(a) and _verified(b):
                exact = True

    pa, pb = (a.get("place_id") or ""), (b.get("place_id") or "")
    if pa and pa == pb:
        score += 50
        exact = True

    ha, hb = (a.get("phone") or ""), (b.get("phone") or "")
    same_phone = bool(ha) and ha == hb
    if same_phone:
        if a.get("shared_phone") or b.get("shared_phone"):  # confirmed shared phone — halved, weak
            score += 20
        else:
            score += 40
            exact = True

    include_unit = bool(a.get("multi_unit") or b.get("multi_unit"))
    ka = addr_key(a.get("street"), a.get("zip5"), a.get("unit"), include_unit)
    kb = addr_key(b.get("street"), b.get("zip5"), b.get("unit"), include_unit)
    same_addr = bool(a.get("street")) and bool(b.get("street")) and ka == kb and bool((a.get("zip5") or "")[:5])
    if same_addr:
        score += 25

    nsim, _dm = namecheck.score_names(a.get("name") or "", b.get("name") or "", abbrev, generic)
    if nsim >= 0.95:
        score += 30
    elif nsim >= 0.85:
        score += 20
    elif nsim >= 0.75:
        score += 10

    if all(a.get(k) is not None for k in ("lat", "lng")) and all(b.get(k) is not None for k in ("lat", "lng")):
        d = haversine_m(a["lat"], a["lng"], b["lat"], b["lng"])
        if d < 150:
            score += 10
        elif d > 25000:
            score -= 20

    za, zb = (a.get("zip5") or "")[:5], (b.get("zip5") or "")[:5]
    if za and za == zb:
        score += 5

    # different phone AND different verified domain
    if ha and hb and ha != hb and da and db and da != db and _verified(a) and _verified(b):
        score -= 25

    # different street number, same street
    na, sa = street_number_and_name(a.get("street"))
    nb, sb = street_number_and_name(b.get("street"))
    if sa and sa == sb and na and nb and na != nb:
        score -= 15

    return max(0.0, min(100.0, score)), exact


def both_confirmed_different_address(a: dict, b: dict) -> bool:
    if not (a.get("confirmed") and b.get("confirmed")):
        return False
    include_unit = bool(a.get("multi_unit") or b.get("multi_unit"))
    ka = addr_key(a.get("street"), a.get("zip5"), a.get("unit"), include_unit)
    kb = addr_key(b.get("street"), b.get("zip5"), b.get("unit"), include_unit)
    return bool(a.get("street")) and bool(b.get("street")) and ka != kb


def match_band(score: float, exact: bool, confirmed_diff_addr: bool) -> str:
    """merge / review / separate (appendix B thresholds)."""
    if confirmed_diff_addr:  # two confirmed addresses never merge
        return "separate"
    if score >= 80 and exact:
        return "merge"
    if score >= 50:  # 50..79, or >=80 without an exact key
        return "review"
    return "separate"


# --- clustering --------------------------------------------------------------


class _UnionFind:
    def __init__(self, n: int):
        self.parent = list(range(n))

    def find(self, x: int) -> int:
        while self.parent[x] != x:
            self.parent[x] = self.parent[self.parent[x]]
            x = self.parent[x]
        return x

    def union(self, x: int, y: int) -> None:
        rx, ry = self.find(x), self.find(y)
        if rx != ry:
            self.parent[min(rx, ry)] = max(rx, ry)
            self.parent[max(rx, ry)] = min(rx, ry)


def cluster_records(records: list[dict], abbrev: dict, generic) -> tuple[list[list[int]], list[tuple[int, int, float]]]:
    """Pairwise-score every record pair. Auto-merge pairs union into one cluster;
    review-band pairs are returned for an M1 queue. Returns (clusters, review_pairs)
    where clusters is a list of index lists (grouping order preserved)."""
    n = len(records)
    uf = _UnionFind(n)
    review: list[tuple[int, int, float]] = []
    for i in range(n):
        for j in range(i + 1, n):
            cda = both_confirmed_different_address(records[i], records[j])
            score, exact = score_match(records[i], records[j], abbrev, generic)
            band = match_band(score, exact, cda)
            if band == "merge":
                uf.union(i, j)
            elif band == "review":
                review.append((i, j, round(score, 1)))

    groups: dict[int, list[int]] = {}
    order: list[int] = []
    for i in range(n):
        root = uf.find(i)
        if root not in groups:
            groups[root] = []
            order.append(root)
        groups[root].append(i)
    return [groups[r] for r in order], review
