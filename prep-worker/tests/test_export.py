"""Pure unit tests for worker.export. Run: python3 -m tests.test_export"""

import csv
import io
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from worker import export as ex  # noqa: E402

passed = 0
failed = 0


def check(name, got, want):
    global passed, failed
    if got == want:
        passed += 1
    else:
        failed += 1
        print(f"FAIL: {name}\n   got:  {got!r}\n   want: {want!r}")


# columns match the OF-1 schema exactly (order + set)
schema_dir = Path(__file__).resolve().parent.parent / "schema"
comp_schema = json.loads((schema_dir / "companies.schema.json").read_text())
cont_schema = json.loads((schema_dir / "contacts.schema.json").read_text())
check("company columns match schema", ex.COMPANY_COLUMNS, list(comp_schema["properties"].keys()))
check("contact columns match schema", ex.CONTACT_COLUMNS, list(cont_schema["properties"].keys()))

company = {
    "id": "c-123", "name": "Acme Plumbing", "status": "prospect", "address": "123 Main St",
    "city": "Cleveland", "state": "OH", "zip5": "44101", "phone": "+12165551212", "email": "info@acme.com",
    "website": "https://acme.com", "industry": "Plumbing", "priority_score": 3,
    "priority_explanation": "2 signals: commercial address, 20+ Google reviews",
    "place_id": "ChIJ", "lat": 41.5, "lng": -81.7, "identity_status": "confirmed",
    "excluded_from_cohort": False, "source_program_id": None,
    "priority_signals": {"commercial_address": True}, "created_at": datetime(2026, 12, 10, tzinfo=timezone.utc),
}
row = ex.company_row(company)
check("company_ref = id", row["company_ref"], "c-123")
check("zip from zip5", row["zip"], "44101")
check("address type blank default", row["address_type"], "")
check("address type kept", ex.company_row(company, address_type="commercial")["address_type"], "commercial")
check("address type unknown -> blank", ex.company_row(company, address_type="unknown")["address_type"], "")
check("company email", row["email"], "info@acme.com")
check("source local_search", row["source"], "local_search")
check("excluded bool->str", row["excluded_from_cohort"], "false")
check("priority_signals json", row["priority_signals"], json.dumps({"commercial_address": True}))
check("collected_at date", row["collected_at"], "2026-12-10")
check("owner_email blank default", row["owner_email"], "")
check("source_program_id blank when none", row["source_program_id"], "")

contact = {
    "first_name": "Jane", "last_name": "Doe", "title": "President", "email": "jane@acme.com",
    "phone": "", "role_category": "owner", "current_status": "current",
    "is_suggested_decision_maker": True, "source": "website", "evidence_url": "",
}
crow = ex.contact_row(contact, "c-123")
check("contact company_ref", crow["company_ref"], "c-123")
check("contact unreviewed is possible", crow["is_possible_contact"], "true")
check("client list contact is not", ex.contact_row({**contact, "source": "source"}, "c", "client")["is_possible_contact"], "false")
check("VIO contact is", ex.contact_row({**contact, "source": "source"}, "c", "vio")["is_possible_contact"], "true")
check("contact dm bool->str", crow["is_suggested_decision_maker"], "true")

check("export never carries a po box", ex.company_row({**company, "address": "PO Box 34355"})["address"], "")

check("export never carries a social page", ex.company_row({**company, "website": "https://youtube.com/@x"})["website"], "")

# CSV round-trips with the right header + values
csv_text = ex.to_csv(ex.COMPANY_COLUMNS, [row])
reader = list(csv.DictReader(io.StringIO(csv_text)))
check("csv header", list(reader[0].keys()), ex.COMPANY_COLUMNS)
check("csv value", reader[0]["company_name"], "Acme Plumbing")

# a value containing a comma is quoted and survives the round trip
tricky = ex.company_row({**company, "name": "Acme, Inc.", "id": "c-9"})
rt = list(csv.DictReader(io.StringIO(ex.to_csv(ex.COMPANY_COLUMNS, [tricky]))))
check("comma survives csv", rt[0]["company_name"], "Acme, Inc.")

print(f"\n{passed} passed, {failed} failed")
sys.exit(0 if failed == 0 else 1)
