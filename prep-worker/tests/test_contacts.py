"""Pure unit tests for worker.contacts. Run: python3 -m tests.test_contacts"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from worker import contacts as ct  # noqa: E402

passed = 0
failed = 0


def check(name, got, want):
    global passed, failed
    if got == want:
        passed += 1
    else:
        failed += 1
        print(f"FAIL: {name}\n   got:  {got!r}\n   want: {want!r}")


# copyright year
check("copyright single", ct.newest_copyright_year("© 2019 Acme"), 2019)
check("copyright range", ct.newest_copyright_year("Copyright 2015-2022 Acme"), 2022)
check("copyright none", ct.newest_copyright_year("no year here"), None)

# downgrade
check("downgrade current", ct.downgrade("current"), "unclear")
check("downgrade unclear", ct.downgrade("unclear"), "historical")
check("downgrade historical", ct.downgrade("historical"), "historical")

# copyright downgrade applied
ppl = [{"first_name": "A", "current_status": "current"}, {"first_name": "B", "current_status": "unclear"}]
old = ct.apply_copyright_downgrade(ppl, 2019, 2026)  # 7 years old -> downgrade
check("downgrade old year", [p["current_status"] for p in old], ["unclear", "historical"])
fresh = ct.apply_copyright_downgrade(ppl, 2024, 2026)  # 2 years -> keep
check("no downgrade fresh", [p["current_status"] for p in fresh], ["current", "unclear"])
check("no downgrade missing year", ct.apply_copyright_downgrade(ppl, None, 2026), ppl)

# decision maker rule
check("dm current owner", ct.is_suggested_decision_maker("owner", "current"), True)
check("dm current purchasing", ct.is_suggested_decision_maker("purchasing", "current"), True)
check("dm current technician", ct.is_suggested_decision_maker("technician", "current"), False)
check("dm historical owner", ct.is_suggested_decision_maker("owner", "historical"), False)
check("dm unclear owner", ct.is_suggested_decision_maker("owner", "unclear"), False)

# merge: email wins, fills blanks
merged = ct.merge_people([
    {"first_name": "Jane", "last_name": "Doe", "email": "jane@acme.com", "title": ""},
    {"first_name": "Jane", "last_name": "Doe", "email": "jane@acme.com", "title": "President"},  # same email
    {"first_name": "John", "last_name": "Smith"},  # name-only, distinct
    {"first_name": "", "last_name": ""},  # no key -> dropped
])
check("merge count", len(merged), 2)
check("merge fills title", merged[0]["title"], "President")
check("merge distinct name", merged[1]["first_name"], "John")

# merge: same name no email collapses
m2 = ct.merge_people([
    {"first_name": "Al", "last_name": "Roe", "title": "Owner"},
    {"first_name": "al", "last_name": "roe", "phone": "216"},
])
check("merge name case-insensitive", len(m2), 1)
check("merge name fills phone", m2[0]["phone"], "216")

# --- reviewer / testimonial filtering ---
check("reviewer by role", ct.is_reviewer_person({"first_name": "Bob", "last_name": "Smith", "role_category": "customer"}), True)
check("reviewer by role variant", ct.is_reviewer_person({"first_name": "Bob", "role_category": "customer_or_reviewer"}), True)
check("reviewer generic name", ct.is_reviewer_person({"first_name": "Local", "last_name": "Homeowner"}), True)
check("reviewer satisfied customer", ct.is_reviewer_person({"first_name": "Satisfied", "last_name": "Customer"}), True)
check("real owner kept", ct.is_reviewer_person({"first_name": "Shawn", "last_name": "Stypa", "role_category": "owner"}), False)
check("real staff no role kept", ct.is_reviewer_person({"first_name": "Jane", "last_name": "Doe"}), False)
check("homeowner surname real first kept", ct.is_reviewer_person({"first_name": "Dave", "last_name": "Homeowner"}), False)
dropped = ct.drop_reviewer_names([
    {"first_name": "Shawn", "last_name": "Stypa", "role_category": "owner"},
    {"first_name": "Local", "last_name": "Homeowner"},
    {"first_name": "Jane", "last_name": "Buyer", "role_category": "reviewer"},
])
check("drop_reviewer_names keeps staff", [p["first_name"] for p in dropped], ["Shawn"])

print(f"\n{passed} passed, {failed} failed")
sys.exit(0 if failed == 0 else 1)
