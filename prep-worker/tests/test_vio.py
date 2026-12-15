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

print(f"\n{passed} passed, {failed} failed")
sys.exit(0 if failed == 0 else 1)
