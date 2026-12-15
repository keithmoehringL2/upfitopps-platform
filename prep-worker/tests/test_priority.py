"""Pure unit tests for worker.priority. Run: python3 -m tests.test_priority"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from worker import priority as p  # noqa: E402

passed = 0
failed = 0


def check(name, got, want):
    global passed, failed
    if got == want:
        passed += 1
    else:
        failed += 1
        print(f"FAIL: {name}\n   got:  {got!r}\n   want: {want!r}")


def score(**kw):
    return p.priority_signals(**kw)[0]


# the bands: 0->1, 1->2, 2->3, 3->4, 4->4, 5+->5
check("0 signals", score(), 1)
check("1 signal", score(commercial_address=True), 2)
check("2 signals", score(commercial_address=True, review_count=20), 3)
check("3 signals", score(vio_fleet=True, commercial_address=True, review_count=20), 4)
check("4 signals", score(vio_fleet=True, commercial_address=True, review_count=20, team_count=3), 4)
check("5 signals", score(vio_fleet=True, commercial_address=True, review_count=20, team_count=3, services_count=5), 5)
check("7 signals", score(vio_fleet=True, commercial_address=True, website_fresh_mobile=True,
                         team_count=5, services_count=9, areas_count=4, review_count=99), 5)

# thresholds are >=
check("team 2 not enough", p.priority_signals(team_count=2)[1]["team_3plus"], False)
check("team 3 ok", p.priority_signals(team_count=3)[1]["team_3plus"], True)
check("services 4 not enough", p.priority_signals(services_count=4)[1]["services_5plus"], False)
check("reviews 19 not enough", p.priority_signals(review_count=19)[1]["reviews_20plus"], False)
check("areas 3 ok", p.priority_signals(areas_count=3)[1]["areas_3plus"], True)

# explanation
_s, _sig, expl = p.priority_signals(commercial_address=True, review_count=25)
check("explanation lists signals", "commercial address" in expl and "20+ Google reviews" in expl, True)
check("explanation count", expl.startswith("2 signals:"), True)
_s0, _sig0, expl0 = p.priority_signals()
check("explanation none", expl0, "0 signals: none")

print(f"\n{passed} passed, {failed} failed")
sys.exit(0 if failed == 0 else 1)
