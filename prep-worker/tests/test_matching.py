"""Pure unit tests for worker.matching. Run: python3 -m tests.test_matching"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from worker import matching as m  # noqa: E402

passed = 0
failed = 0
ABBREV: dict = {}
GENERIC: frozenset = frozenset()


def check(name, got, want):
    global passed, failed
    if got == want:
        passed += 1
    else:
        failed += 1
        print(f"FAIL: {name}\n   got:  {got!r}\n   want: {want!r}")


def band_of(a, b):
    cda = m.both_confirmed_different_address(a, b)
    score, exact = m.score_match(a, b, ABBREV, GENERIC)
    return m.match_band(score, exact, cda), round(score, 1), exact


# exact duplicate: same phone + address + name, no website -> ~95 merge
A = {"name": "Acme Plumbing", "phone": "+12165551212", "street": "123 Main St", "zip5": "44101"}
B = {"name": "Acme Plumbing", "phone": "+12165551212", "street": "123 Main St", "zip5": "44101"}
band, score, _ = band_of(A, B)
check("dup band", band, "merge")
check("dup score", score, 100.0)  # 40 phone + 25 addr + 30 name + 5 zip = 100

# two franchise locations, confirmed addresses, same domain -> never merge (hard rule)
F1 = {"name": "Roto Rooter", "root_domain": "rotorooter.com", "website_status": "verified",
      "street": "100 Oak St", "zip5": "44101", "phone": "+12165550001", "confirmed": True}
F2 = {"name": "Roto Rooter", "root_domain": "rotorooter.com", "website_status": "verified",
      "street": "900 Elm Ave", "zip5": "44107", "phone": "+12165550002", "confirmed": True}
band, score, exact = band_of(F1, F2)
check("franchise not merged (confirmed addrs)", band, "separate")

# same guard via a confirmed SHARED domain (unconfirmed addrs): halved + not exact -> not merge
G1 = {"name": "Roto Rooter", "root_domain": "rotorooter.com", "website_status": "verified",
      "shared_domain": True, "street": "100 Oak St", "zip5": "44101"}
G2 = {"name": "Roto Rooter", "root_domain": "rotorooter.com", "website_status": "verified",
      "shared_domain": True, "street": "900 Elm Ave", "zip5": "44107"}
band, score, exact = band_of(G1, G2)
check("shared domain halved not exact", exact, False)
check("shared domain not merged", band != "merge", True)  # 30 (halved) + 30 name = 60 -> review

# possible move: same phone + name, different address same town -> 70-75 review
M1 = {"name": "Bob's Auto", "phone": "+13305559999", "street": "10 First St", "zip5": "44301"}
M2 = {"name": "Bob's Auto", "phone": "+13305559999", "street": "55 Second St", "zip5": "44301"}
band, score, _ = band_of(M1, M2)
check("move band review", band, "review")  # 40 phone + 30 name + 5 zip = 75

# same building, different phone and name -> <=40 separate
S1 = {"name": "Acme Dental", "phone": "+12165551111", "street": "500 Tower Rd", "zip5": "44114"}
S2 = {"name": "Zeta Legal", "phone": "+12165552222", "street": "500 Tower Rd", "zip5": "44114"}
band, score, _ = band_of(S1, S2)
check("same building diff biz separate", band, "separate")  # 25 addr + 5 zip = 30

# two confirmed addresses never merge, even on a strong score
C1 = {"name": "Acme Plumbing", "phone": "+12165551212", "street": "123 Main St", "zip5": "44101",
      "confirmed": True}
C2 = {"name": "Acme Plumbing", "phone": "+12165551212", "street": "456 Other St", "zip5": "44101",
      "confirmed": True}
band, score, _ = band_of(C1, C2)
check("two confirmed addrs never merge", band, "separate")

# same place_id -> exact key, strong
P1 = {"name": "Cafe One", "place_id": "ChIJxx", "street": "1 A St", "zip5": "10001"}
P2 = {"name": "Cafe Uno", "place_id": "ChIJxx", "street": "1 A St", "zip5": "10001"}
band, score, exact = band_of(P1, P2)
check("place_id exact", exact, True)
check("place_id merge", band, "merge")  # 50 place + 25 addr + 5 zip + name(>=10) >= 80

# distance penalty: same name only, far apart -> separate
D1 = {"name": "Smith Co", "lat": 41.5, "lng": -81.7, "zip5": "44101"}
D2 = {"name": "Smith Co", "lat": 34.0, "lng": -118.2, "zip5": "90001"}
band, score, _ = band_of(D1, D2)
check("far apart separate", band, "separate")  # 30 name - 20 dist = 10

# clustering: 3 records, two are dups, one distinct
recs = [A, B, S1]
clusters, review = m.cluster_records(recs, ABBREV, GENERIC)
check("cluster count", len(clusters), 2)
check("cluster merged pair", sorted(len(c) for c in clusters), [1, 2])

# clustering review pair recorded
recs2 = [M1, M2]
clusters2, review2 = m.cluster_records(recs2, ABBREV, GENERIC)
check("review kept separate", len(clusters2), 2)
check("review pair recorded", len(review2), 1)

# addr_key unit handling
check("addr_key ignores unit by default",
      m.addr_key("123 Main St", "44101", "Ste 5", False),
      m.addr_key("123 Main St", "44101", "Ste 9", False))
check("addr_key uses unit when multi",
      m.addr_key("123 Main St", "44101", "Ste 5", True) != m.addr_key("123 Main St", "44101", "Ste 9", True),
      True)

print(f"\n{passed} passed, {failed} failed")
sys.exit(0 if failed == 0 else 1)
