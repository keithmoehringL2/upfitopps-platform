"""Pure unit tests for worker.region. Run: python3 -m tests.test_region"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from worker import region as rg  # noqa: E402

passed = 0
failed = 0


def check(name, got, want):
    global passed, failed
    if got == want:
        passed += 1
    else:
        failed += 1
        print(f"FAIL: {name}\n   got:  {got!r}\n   want: {want!r}")


FL = "1234 Palm Ave, Tampa, FL 33601, USA"
TX = "27250 Lana Ln, Conroe, TX 77385, USA"

check("state from address", rg.address_state(TX), "TX")
check("state, zip+4", rg.address_state("1 A St, Austin, TX 78701-1234, USA"), "TX")
check("state, no zip", rg.address_state("Houston, TX, USA"), "TX")
check("no state", rg.address_state("Houston"), "")
check("non-US", rg.address_state("1 King St, Toronto, ON M5H 1A1, Canada"), "")

check("target states cleaned", rg.target_states(["tx", "Louisiana", "ZZ", ""]), {"TX", "LA"})
check("target states none", rg.target_states(None), set())
check("target states string ignored", rg.target_states("TX"), set())

check("run states win", rg.allowed_states({"TX"}, "FL"), {"TX"})
check("falls back to record state", rg.allowed_states(set(), "Texas"), {"TX"})
check("bad record state -> no check", rg.allowed_states(set(), "TE"), set())

check("Florida listing rejected for TX run", rg.in_region(FL, {"TX"}), False)
check("Texas listing kept", rg.in_region(TX, {"TX"}), True)
check("two states", rg.in_region(FL, {"TX", "FL"}), True)
check("no region -> anything", rg.in_region(FL, set()), True)
check("unreadable state rejected when region set", rg.in_region("Somewhere", {"TX"}), False)

print(f"\n{passed} passed, {failed} failed")
sys.exit(0 if failed == 0 else 1)
