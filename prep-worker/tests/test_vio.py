"""Pure unit tests for worker.vio. Run: python3 -m tests.test_vio
(from prep-worker/). No pytest / no deps / no workbook needed."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from worker import vio  # noqa: E402

passed = 0
failed = 0


def check(name, got, want):
    global passed, failed
    if got == want:
        passed += 1
    else:
        failed += 1
        print(f"FAIL: {name}\n   got:  {got!r}\n   want: {want!r}")


# ---- helpers ----
check("po box cleared", vio.clean_vio_address("P O BOX 123"), "")
check("po box variant", vio.clean_vio_address("PO Box 9"), "")
check("real address kept", vio.clean_vio_address(" 123 Main St "), "123 Main St")
check("truncated at 30", vio.is_truncated("A" * 30), True)
check("not truncated 29", vio.is_truncated("A" * 29), False)

# ---- fleet_text ----
fleet = vio.fleet_text([
    {"MAKE": "FORD", "SERIES": "TRANSIT", "YR_MDL": "2020", "TOTAL_UNITS": "3"},
    {"MAKE": "FORD", "SERIES": "TRANSIT", "YR_MDL": "2020", "TOTAL_UNITS": "1"},
    {"MAKE": "RAM", "SERIES": "RAM PROMASTER", "YR_MDL": "2019.0", "TOTAL_UNITS": "2"},
])
check("fleet strips make prefix + sorts by count",
      fleet, "FORD TRANSIT 2020 (x4); RAM PROMASTER 2019 (x2)")

# ---- roll_up: two addresses for one name stay separate; counts by tab ----
rows = [
    {"REG_NAME": "Acme Plumbing", "REG_ADDRESS": "123 Main St", "CITY": "HOUSTON",
     "STATE": "TEXAS", "ZIP": "77001", "BUS_PHONE": "7135551212", "MAKE": "FORD",
     "SERIES": "TRANSIT", "YR_MDL": "2021", "TOTAL_UNITS": "2", "SIC4_DESC": "PLUMBING",
     "FIRST_NAME": "JANE", "LAST_NAME": "DOE", "TITLE": "OWNER",
     "REG_CARRIER_TYPE": "PRIVATE", "_vtab": "van"},
    {"REG_NAME": "Acme Plumbing", "REG_ADDRESS": "123 Main St", "CITY": "HOUSTON",
     "STATE": "TEXAS", "ZIP": "77001", "BUS_PHONE": "7135551212", "MAKE": "RAM",
     "SERIES": "1500", "YR_MDL": "2020", "TOTAL_UNITS": "3", "SIC4_DESC": "PLUMBING",
     "FIRST_NAME": "JANE", "LAST_NAME": "DOE", "TITLE": "OWNER",
     "REG_CARRIER_TYPE": "PRIVATE", "_vtab": "pickup"},
    {"REG_NAME": "Acme Plumbing", "REG_ADDRESS": "500 West Ave", "CITY": "HOUSTON",
     "STATE": "TEXAS", "ZIP": "77002", "BUS_PHONE": "", "MAKE": "FORD",
     "SERIES": "F150", "YR_MDL": "2022", "TOTAL_UNITS": "1", "SIC4_DESC": "PLUMBING",
     "_vtab": "pickup"},
]
companies = vio.roll_up(rows)
check("roll_up: two addresses -> two records", len(companies), 2)
main = [c for c in companies if c["street"] == "123 Main St"][0]
check("roll_up total vehicles", main["total_vehicles"], 5)
check("roll_up trucks (pickup tab)", main["truck_count"], 3)
check("roll_up vans (van tab)", main["van_count"], 2)
check("roll_up state normalized", main["state"], "TX")
check("roll_up phone normalized", main["phone"], "+17135551212")
check("roll_up contact", (main["first_name"], main["last_name"]), ("JANE", "DOE"))
check("roll_up carrier type", main["reg_carrier_type"], "PRIVATE")

# ---- industry selection (VP-3) ----
inds = {"Plumbing", "HVAC", "Dealerships"}
sic = {"PLUMBING": "Plumbing", "MOTOR VEHICLE DEALERS-USED ONLY": "Dealerships"}
comps = [
    {"sic4_desc": "PLUMBING", "total_vehicles": 5},
    {"sic4_desc": "MOTOR VEHICLE DEALERS-USED ONLY", "total_vehicles": 2},
    {"sic4_desc": "MEDICAL EQUIPMENT RENTAL & LEASING", "total_vehicles": 1},
]
# no selection -> everything processed, unmapped flagged
vio.apply_industry_selection(comps, None, inds, sic)
check("sel none: plumbing processed", comps[0]["industry_status"], "")
check("sel none: dealership processed", comps[1]["industry_status"], "")
check("sel none: unmapped flagged", comps[2]["industry_status"], "unmapped")
check("sel none: unmapped industry is None", comps[2]["industry"], None)
# select Plumbing only -> dealership set aside, unmapped still flagged (never dropped)
vio.apply_industry_selection(comps, {"Plumbing"}, inds, sic)
check("sel plumbing: plumbing kept", comps[0]["industry_status"], "")
check("sel plumbing: dealership set aside", comps[1]["industry_status"], "industry not selected")
check("sel plumbing: unmapped still flagged", comps[2]["industry_status"], "unmapped")
summary = vio.unmapped_sic_summary(comps)
check("unmapped summary one row", len(summary), 1)
check("unmapped summary desc", summary[0]["sic4_desc"], "MEDICAL EQUIPMENT RENTAL & LEASING")

# ---- entity check (VP-4 / M3) ----
check("person: reg name = first last",
      vio.looks_like_person("DANNY ZALEWSKI", "DANNY", "ZALEWSKI"), True)
check("person: last first order",
      vio.looks_like_person("ZALEWSKI DANNY", "DANNY", "ZALEWSKI"), True)
check("person: with middle initial",
      vio.looks_like_person("DANNY J ZALEWSKI", "DANNY", "ZALEWSKI"), True)
check("person: business suffix not a person",
      vio.looks_like_person("ZALEWSKI PLUMBING LLC", "DANNY", "ZALEWSKI"), False)
check("person: no contact fields",
      vio.looks_like_person("SOME SHOP", "", ""), False)
check("holding: holdings", vio.looks_like_holding("SMITH HOLDINGS"), True)
check("holding: family trust", vio.looks_like_holding("THE SMITH FAMILY TRUST"), True)
check("holding: normal business no", vio.looks_like_holding("ACME PLUMBING"), False)
check("lessor: carrier DEALER",
      vio.looks_like_lessor_or_dealer("1 10 MOTORS", "", "DEALER"), True)
check("lessor: enterprise in secondary",
      vio.looks_like_lessor_or_dealer("ACME LLC", "ENTERPRISE FLEET MANAGEMENT", "PRIVATE"), True)
check("lessor: normal private no",
      vio.looks_like_lessor_or_dealer("ACME PLUMBING", "NAME NOT AVAILABLE", "PRIVATE"), False)

# classify_entity + exemption
# reg_name IS the person's name AND carrier is DEALER -> person wins over dealer
person_at_dealer = {"reg_name": "DANNY ZALEWSKI", "first_name": "DANNY", "last_name": "ZALEWSKI",
                    "secondary_name": "", "reg_carrier_type": "DEALER"}
check("classify: person takes priority", vio.classify_entity(person_at_dealer, False), "person")
# a dealership name with a contact person is NOT a person registration -> dealer
dealer_with_contact = {"reg_name": "1 10 MOTORS", "first_name": "DANNY", "last_name": "ZALEWSKI",
                       "secondary_name": "", "reg_carrier_type": "DEALER"}
check("classify: dealer w/ contact is dealer not person",
      vio.classify_entity(dealer_with_contact, False), "lessor_or_dealer")
pure_dealer = {"reg_name": "1 10 MOTORS", "first_name": "", "last_name": "",
               "secondary_name": "", "reg_carrier_type": "DEALER"}
check("classify: dealer flagged when not exempt", vio.classify_entity(pure_dealer, False), "lessor_or_dealer")
check("classify: dealer kept when exempt", vio.classify_entity(pure_dealer, True), None)
normal = {"reg_name": "ACME PLUMBING LLC", "first_name": "", "last_name": "",
          "secondary_name": "NAME NOT AVAILABLE", "reg_carrier_type": "PRIVATE"}
check("classify: normal business not flagged", vio.classify_entity(normal, False), None)

# apply_entity_check exemption is driven by selected industries
ents = [dict(pure_dealer)]
vio.apply_entity_check(ents, {"Plumbing"})
check("apply: dealer flagged (plumbing-only run)", ents[0]["entity_flag"], "lessor_or_dealer")
ents = [dict(pure_dealer)]
vio.apply_entity_check(ents, {"Plumbing", "Auto Dealers"})
check("apply: dealer kept (auto dealers selected)", ents[0]["entity_flag"], None)

# ---- VIO names (VP-6) ----
ABBR = {"plmg": "plumbing", "elec": "electric", "htg": "heating", "elge": "electric"}
GEN = {"company", "services", "inc"}

check("expand: abbrevs expanded",
      vio.expand_vio_name("ELGE PLMG HTG", ABBR), ["electric", "plumbing", "heating"])
check("expand: legal suffix dropped",
      vio.expand_vio_name("ACME PLMG LLC", ABBR), ["acme", "plumbing"])
check("expand: truncated keeps fragment as-is",
      vio.expand_vio_name("CARLYSLE ENGINEERI", ABBR, truncated=True), ["carlysle", "engineeri"])

check("fallback: expanded + title-cased",
      vio.fallback_display_name("ELGE PLMG HTG", ABBR), "Electric Plumbing Heating")
check("fallback: fragment kept as-is (title)",
      vio.fallback_display_name("CARLYSLE ENGINEERI", ABBR, truncated=True), "Carlysle Engineeri")

check("search: name + city then name + street (expanded)",
      vio.vio_search_terms("ACME PLMG", "Houston", "123 Main St", ABBR),
      ["acme plumbing Houston", "acme plumbing 123 Main St"])
check("search: fragment left OUT of search text",
      vio.vio_search_terms("CARLYSLE ENGINEERI", "Houston", "", ABBR, truncated=True),
      ["carlysle Houston"])

# truncated matching: whole name matches as the start of the site name
s, _ = vio.score_vio_name("CARLYSLE ENGINEERI", "Carlysle Engineering", ABBR, GEN, truncated=True)
check("score: truncated start-of-name match", s >= 0.9, True)
s2, _ = vio.score_vio_name("ACME PLMG CONS", "Acme Plumbing Construction", ABBR, GEN, truncated=True)
check("score: truncated body+fragment match", s2 >= 0.9, True)
s3, _ = vio.score_vio_name("ACME PLMG", "Beta Roofing", ABBR, GEN, truncated=True)
check("score: truncated no match is low", s3 < 0.6, True)
# non-truncated delegates to namecheck (abbrev-aware): ELEC == Electric
s4, _ = vio.score_vio_name("ACME ELEC", "Acme Electric", ABBR, GEN)
check("score: non-truncated abbrev match", s4 >= 0.9, True)

ua = dict(vio.find_unknown_abbreviations(["ELGE PLMG HTG", "DMH ELEC", "ACME PLMG"], ABBR))
check("unknown-abbrev: flags DMH (not in table)", ua.get("dmh"), 1)
check("unknown-abbrev: skips known PLMG", "plmg" in ua, False)
check("unknown-abbrev: skips normal word ACME", "acme" in ua, False)

print(f"\n{passed} passed, {failed} failed")
sys.exit(0 if failed == 0 else 1)
