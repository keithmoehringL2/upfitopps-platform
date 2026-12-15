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

# --- assign_emails (recover emails the AI missed) ---
a1 = ct.assign_emails([{"first_name": "Jane", "last_name": "Doe"}], ["jane.doe@acme.com"])
check("assign by full name local-part", a1[0].get("email"), "jane.doe@acme.com")
a2 = ct.assign_emails([{"first_name": "Jane", "last_name": "Doe"}], ["jdoe@acme.com"])
check("assign by initial+last", a2[0].get("email"), "jdoe@acme.com")
a3 = ct.assign_emails([{"first_name": "Jane", "last_name": "Doe", "email": "set@acme.com"}], ["jane@acme.com"])
check("assign never overwrites", a3[0].get("email"), "set@acme.com")
a4 = ct.assign_emails([{"first_name": "Bob", "last_name": "Lee"}], ["info@acme.com"])
check("assign single person single email (generic)", a4[0].get("email"), "info@acme.com")
a5 = ct.assign_emails(
    [{"first_name": "Bob", "last_name": "Lee"}, {"first_name": "Sue", "last_name": "Kim"}],
    ["info@acme.com"],
)
check("assign skips generic when 2 people", [p.get("email") for p in a5], [None, None])
a6 = ct.assign_emails([{"first_name": "Al", "last_name": "Roe"}], [])
check("assign no emails noop", a6[0].get("email"), None)
# site_domain: backstop attaches a same-domain email, never an off-domain/free one
a7 = ct.assign_emails([{"first_name": "Bob", "last_name": "Lee"}], ["info@acme.com"], "acme.com")
check("backstop attaches same-domain", a7[0].get("email"), "info@acme.com")
a8 = ct.assign_emails([{"first_name": "Bob", "last_name": "Lee"}], ["bob123@gmail.com"], "acme.com")
check("backstop skips off-domain free-mail", a8[0].get("email"), None)
a9 = ct.assign_emails([{"first_name": "Bob", "last_name": "Lee"}], ["boblee@gmail.com"], "acme.com")
check("name-match still attaches free-mail", a9[0].get("email"), "boblee@gmail.com")
a10 = ct.assign_emails(
    [{"first_name": "Dana", "last_name": "Fox"}],  # matches neither local-part → backstop decides
    ["contact@gmail.com", "hello@acme.com"], "acme.com",
)
check("backstop prefers same-domain, skips free-mail", a10[0].get("email"), "hello@acme.com")

print(f"\n{passed} passed, {failed} failed")
sys.exit(0 if failed == 0 else 1)
