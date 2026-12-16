"""Pure unit tests for worker.client (client data processor, CP-1..3).
Run: python3 -m tests.test_client (from prep-worker/). No pytest / no deps."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from worker import client, export  # noqa: E402

FREE = {"gmail.com", "yahoo.com"}


def _rec(**kw):
    base = {f: None for f in ("name", "street", "unit", "city", "state", "zip5", "phone", "website", "industry")}
    return {**base, **kw}


def test_fill_blanks_never_overwrites_client_values():
    rec = _rec(name="Acme Plumbing", street="1 Main St", city="Akron", state="OH", zip5="44301", phone="+13305551111")
    sv = client.secondary(None)
    cand = {"name": "ACME Plumbing LLC", "phone": "+13305559999", "street": "9 Other Rd", "city": "Kent",
            "state": "OH", "zip5": "44240", "website": "https://acme.com", "industry": "Plumbing"}
    up = client.fill_blanks(rec, cand, "places", sv)
    assert up == {"website": "https://acme.com", "industry": "Plumbing"}
    assert sv["filled"] == {"website": "places", "industry": "places"}
    # Google's conflicting values are kept as secondary values (CP-2)
    assert sv["places"]["phone"] == "+13305559999" and sv["places"]["street"] == "9 Other Rd"


def test_fill_blanks_address_fills_only_blanks_when_it_agrees():
    rec = _rec(name="Acme", city="Akron", phone="+13305551111")  # city but no street
    sv = client.secondary(None)
    up = client.fill_blanks(rec, {"street": "1 Main St", "city": "Akron", "state": "OH", "zip5": "44333"}, "website", sv)
    assert up == {"street": "1 Main St", "state": "OH", "zip5": "44333"}  # client's city kept
    assert sv["filled"]["street"] == "website" and "city" not in sv["filled"]


def test_fill_blanks_address_elsewhere_is_secondary_only():
    rec = _rec(name="Buckeye HVAC", city="Canton", state="OH", zip5="44702")
    sv = client.secondary(None)
    up = client.fill_blanks(rec, {"street": "100 Main St", "city": "Anytown", "state": "OH", "zip5": "44101"}, "places", sv)
    assert up == {} and sv["places"]["street"] == "100 Main St"


def test_fill_blanks_no_address_when_client_has_street():
    rec = _rec(name="Acme", street="1 Main St")
    up = client.fill_blanks(rec, {"city": "Akron", "zip5": "44301"}, "places", client.secondary(None))
    assert up == {}


def test_email_domain_website_skips_free_mail():
    assert client.email_domain_website(["bob@gmail.com", "Sue@Acme-Plumbing.com"], FREE) == "acme-plumbing.com"
    assert client.email_domain_website(["bob@gmail.com", None, "not-an-email"], FREE) is None


def test_best_status_never_downgrades_customer():
    assert client.best_status(["prospect", "customer", None]) == "customer"
    assert client.best_status(["prospect", ""]) == "prospect"
    assert client.best_status([None]) is None


def test_field_value_rows_client_selected_google_secondary():
    rec = _rec(name="Acme Plumbing", street="1 Main St", phone="+13305551111", website="https://acme.com")
    sv = client.secondary({"client_fields": ["name", "street", "phone"]})
    sv["places"] = {"phone": "+13305559999", "website": "https://acme.com", "name": "Acme Plumbing"}
    sv["filled"] = {"website": "places"}
    company = {"name": "Acme Plumbing", "address": "1 Main St", "phone": "+13305551111", "website": "https://acme.com"}
    rows = client.field_value_rows(company, [sv], [rec])
    by = {(r["field"], r["source"]): r for r in rows}
    assert by[("phone", "client")]["selected"] is True
    assert by[("phone", "places")]["selected"] is False
    assert by[("street", "client")]["selected"] is True  # street → company 'address'
    assert by[("website", "places")]["selected"] is True  # filled blank
    assert ("name", "places") not in by or by[("name", "places")]["selected"] is False


def test_field_value_rows_untracked_fill_counts_as_google():
    rec = _rec(name="Acme", website="https://acme.com")
    sv = client.secondary({"client_fields": ["name"]})
    rows = client.field_value_rows({"name": "Acme", "website": "https://acme.com"}, [sv], [rec])
    assert {"field": "website", "value": "https://acme.com", "source": "places", "selected": True} in rows


def test_export_row_carries_client_source_owner_and_program():
    row = export.company_row({"id": "c1", "name": "Acme", "status": "customer", "program_code": "AS-1"},
                             source="client", owner_email="dana@dist.com")
    assert row["source"] == "client" and row["owner_email"] == "dana@dist.com"
    assert row["program_code"] == "AS-1" and row["status"] == "customer"



def test_export_contact_source_data_label():
    row = export.contact_row({"first_name": "Pat", "source": "source"}, "c1")
    assert row["source"] == "source_data"
    assert export.contact_row({"first_name": "Al", "source": "website"}, "c1")["source"] == "website"


def test_field_value_rows_website_compared_by_domain():
    rec = _rec(name="Acme", website="acmeplumbing.com")
    sv = client.secondary({"client_fields": ["name", "website"]})
    rows = client.field_value_rows({"name": "Acme", "website": "https://acmeplumbing.com/"}, [sv], [rec])
    assert {"field": "website", "value": "acmeplumbing.com", "source": "client", "selected": True} in rows



def test_field_value_rows_one_selected_per_field():
    a = _rec(name="Acme", website="acmeplumbing.com")
    b = _rec(name="Acme", website="https://acmeplumbing.com/")
    sva = client.secondary({"client_fields": ["name", "website"]})
    svb = client.secondary({"client_fields": ["name"], "filled": {"website": "website"}})
    rows = client.field_value_rows({"name": "Acme", "website": "acmeplumbing.com"}, [sva, svb], [a, b])
    sel = [r for r in rows if r["field"] == "website" and r["selected"]]
    assert len(sel) == 1 and sel[0]["source"] == "client"


if __name__ == "__main__":
    passed = failed = 0
    for _name, _fn in list(globals().items()):
        if _name.startswith("test_") and callable(_fn):
            try:
                _fn()
                passed += 1
            except AssertionError as e:  # noqa: PERF203
                failed += 1
                print(f"FAIL {_name}: {e!r}")
    print(f"{passed} passed, {failed} failed")
    sys.exit(1 if failed else 0)
