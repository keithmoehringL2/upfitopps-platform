"""Pure unit tests for worker.search. Run: python3 -m tests.test_search"""

import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from worker import search as s  # noqa: E402

passed = 0
failed = 0


def check(name, got, want):
    global passed, failed
    if got == want:
        passed += 1
    else:
        failed += 1
        print(f"FAIL: {name}\n   got:  {got!r}\n   want: {want!r}")


# meters conversion sanity: 111.32 km ~ 1 degree latitude
check("1 deg lat", round(s.meters_to_lat_deg(111320), 4), 1.0)

# single cell when radius smaller than a cell
cells = s.build_area_cells(41.5, -81.7, 1000, 5000)
check("small radius -> 1 cell", len(cells), 1)
check("single cell is center", cells[0], (41.5, -81.7))

# grid covers a larger radius; every kept cell center is within radius
CLAT, CLNG, R, CR = 41.5, -81.7, 10000, 3000
cells = s.build_area_cells(CLAT, CLNG, R, CR)
check("multi cell", len(cells) > 1, True)


def within(cell):
    dlat = (cell[0] - CLAT) * 111320.0
    dlng = (cell[1] - CLNG) * 111320.0 * math.cos(math.radians(CLAT))
    return math.hypot(dlng, dlat) <= R + 1  # +1m rounding slack


check("all cells within radius", all(within(c) for c in cells), True)
check("center included", (round(CLAT, 6), round(CLNG, 6)) in cells, True)

# search list = keywords x cells
sl = s.build_search_list(["plumber", "hvac"], [(1.0, 2.0), (3.0, 4.0), (5.0, 6.0)])
check("search list size", len(sl), 6)
check("search list tuple", sl[0], ("plumber", 1.0, 2.0))

# classify
check("keep operational", s.classify_place(("establishment",), "OPERATIONAL", set()), ("keep", ""))
check("hold closed", s.classify_place(("establishment",), "CLOSED_PERMANENTLY", set()), ("hold", "closed"))
check("keep temp closed", s.classify_place(("x",), "CLOSED_TEMPORARILY", set())[0], "keep")
check("hold excluded type", s.classify_place(("lawyer", "x"), "OPERATIONAL", {"lawyer"}), ("hold", "excluded_place_type"))
check("closed beats excluded", s.classify_place(("lawyer",), "CLOSED_PERMANENTLY", {"lawyer"}), ("hold", "closed"))

print(f"\n{passed} passed, {failed} failed")
sys.exit(0 if failed == 0 else 1)
