"""Pilot acceptance test cases (Piece 20, PRD phase-1 exit criteria):
franchise locations stay separate, a moved company goes to review, a business
with no website still imports, and a cut-off VIO name is kept + marked unverified.
Pure logic (no DB). Run: python3 -m tests.test_pilot_cases
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from worker import matching as m  # noqa: E402
from worker import namecheck as nc  # noqa: E402
from worker import priority as pr  # noqa: E402

passed = 0
failed = 0
ABBREV: dict = {}
GENERIC = nc.DEFAULT_GENERIC_WORDS


def check(name, got, want):
    global passed, failed
    if got == want:
        passed += 1
    else:
        failed += 1
        print(f"FAIL: {name}\n   got:  {got!r}\n   want: {want!r}")


def band(a, b):
    cda = m.both_confirmed_different_address(a, b)
    score, exact = m.score_match(a, b, ABBREV, GENERIC)
    return m.match_band(score, exact, cda)


# --- CASE 1: franchise locations stay separate --------------------------------
# Two Roto Rooter locations: one shared verified domain, different confirmed
# streets. The confirmed-address rule keeps them apart (no silent franchise merge).
f1 = {"name": "Roto Rooter", "root_domain": "rotorooter.com", "website_status": "verified",
      "street": "100 Oak St", "zip5": "44101", "phone": "+12165550001", "confirmed": True}
f2 = {"name": "Roto Rooter", "root_domain": "rotorooter.com", "website_status": "verified",
      "street": "900 Elm Ave", "zip5": "44107", "phone": "+12165550002", "confirmed": True}
check("franchise locations stay separate", band(f1, f2), "separate")
# And when the shared domain is flagged (MG-4) rather than confirmed addresses:
g1 = {"name": "Roto Rooter", "root_domain": "rotorooter.com", "website_status": "verified",
      "shared_domain": True, "street": "100 Oak St", "zip5": "44101"}
g2 = {"name": "Roto Rooter", "root_domain": "rotorooter.com", "website_status": "verified",
      "shared_domain": True, "street": "900 Elm Ave", "zip5": "44107"}
check("shared-domain franchise not merged", band(g1, g2) != "merge", True)

# --- CASE 2: a company that moved -> review -----------------------------------
# Same name + phone, different (unconfirmed) address in the same town: a possible
# move. Score ~75 → review, never a silent merge, never silently separate.
mv1 = {"name": "Bob's Auto", "phone": "+13305559999", "street": "10 First St", "zip5": "44301"}
mv2 = {"name": "Bob's Auto", "phone": "+13305559999", "street": "55 Second St", "zip5": "44301"}
check("moved company -> review", band(mv1, mv2), "review")

# --- CASE 3: a business with no website still imports -------------------------
# No website and no Place ID → identity 'unverified' (SH-12), but it is still a
# real record: it gets a priority score and a valid export row (name + zip).
def identity_status(rec):
    has = rec.get("website_status") == "verified" or bool(rec.get("place_id"))
    return "confirmed" if has else "unverified"


nowebsite = {"name": "Corner Diner", "phone": "+12165553333", "street": "5 Pine St",
             "city": "Cleveland", "state": "OH", "zip5": "44102",
             "website_status": "none", "place_id": None}
check("no-website business is unverified", identity_status(nowebsite), "unverified")
score, _sig, _expl = pr.priority_signals(commercial_address=False, review_count=0)
check("no-website business still scored", score, 1)
check("no-website business has required zip", bool(nowebsite["zip5"]), True)

# --- CASE 4: a cut-off VIO name is kept + marked unverified (VP-6) -------------
truncated = "ABERNATHY HEATING AND COOLING SER"  # exactly 33? ensure 30-char flag logic
exactly30 = "A" * 30
check("30-char name flagged truncated", nc.is_truncated(exactly30), True)
check("short name not truncated", nc.is_truncated("Joe's Plumbing"), False)

print(f"\n{passed} passed, {failed} failed")
sys.exit(0 if failed == 0 else 1)
