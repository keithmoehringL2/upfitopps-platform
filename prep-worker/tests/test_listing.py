"""Tests for worker.listing (name-first Google matching for VIO). Cases are from
the Houston Roofers run reviewed by hand on 2026-12-22.
Run: python3 -m tests.test_listing"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from worker import listing as ls  # noqa: E402
from worker.adapters.base import PlaceResult  # noqa: E402

passed = 0
failed = 0


def check(name, got, want):
    global passed, failed
    if got == want:
        passed += 1
    else:
        failed += 1
        print(f"FAIL: {name}\n   got:  {got!r}\n   want: {want!r}")


def place(pid, name, addr, phone="", types=(), website="", status="OPERATIONAL"):
    return PlaceResult(place_id=pid, name=name, formatted_address=addr, lat=1.0, lng=2.0, types=tuple(types),
                       website=website, phone=phone, business_status=status, review_count=5, raw={})


# --- names -------------------------------------------------------------------
for a, b, want in [
    ("White Star Roofing", "White Rock Roofing", ls.DIFFERENT),
    ("White Star Roofing", "Roofing White Star", ls.SAME),
    ("Trust Roofing", "Trusted Roofing LLC", ls.CLOSE),
    ("Joe Ochoa Roofing", "Jose Ochoa Roofing", ls.CLOSE),
    ("Drain Rite", "Drain Right", ls.DIFFERENT),
    ("H Town Seamless Gutters", "H-Town Hydraulics", ls.CLOSE),
    ("Victor Regalado", "Victor Real Estate", ls.DIFFERENT),
    ("De La Vegas Sheet Metal", "Mason Road Sheet Metal", ls.DIFFERENT),
    ("Alpha One Roofing", "Alpha 1 Roofing & Construction, LLC", ls.SAME),
    ("H H Roofing Sheet Metal", "H&H Roofing & Gutters", ls.SAME),
    ("H H Roofing Sheet Metal", "HHH Roofing", ls.CLOSE),
    ("Leaf Guard", "LeafGuard", ls.SAME),
    ("Roofing Services", "Waggoner Roofing Services", ls.DIFFERENT),
    ("Southeast Roofing", "South East Roofing", ls.SAME),
    ("Pizzitola Guttering", "Pizzitola Aluminum Gutter", ls.SAME),
    ("Houston Roofing", "Houston Roofing LLC", ls.CLOSE),  # nothing distinctive: never "same"
]:
    check(f"{a} / {b}", ls.compare_names(a, b, ("Houston",)), want)
check("city ignored", ls.compare_names("Vogler Roofing", "Vogler Roofing of Houston", ("Houston",)), ls.SAME)
check("truncated fragment", ls.compare_names("Brazos Valley Commercial Roofi", "Brazos Valley Commercial Roofing", (), True), ls.SAME)
check("known names: Google's can match", ls.best_name(["Trust Roofing", "Trusted Roofing"], "Trusted Roofing"), ls.SAME)
check("public name keeps capitals", ls.public_name("HHH Roofing, LLC"), "HHH Roofing")
check("public name fixes shouting", ls.public_name("ABC ROOFING INC"), "ABC Roofing")

# --- addresses ---------------------------------------------------------------
check("plain", ls.parse_address("6121 Pinemont Dr, Houston, TX 77092, USA"),
      {"street": "6121 Pinemont Dr", "unit": "", "city": "Houston", "state": "TX", "zip5": "77092"})
check("suite is not the city", ls.parse_address("1 Main St, Ste 200, Katy, TX 77494, USA"),
      {"street": "1 Main St", "unit": "Ste 200", "city": "Katy", "state": "TX", "zip5": "77494"})
check("service area has no street", ls.parse_address("Houston, TX, USA"),
      {"street": "", "unit": "", "city": "Houston", "state": "TX", "zip5": ""})
check("same street", ls.same_street("12939 Folkcrest Way", "12939 Folkcrest Wy"), True)
check("other number", ls.same_street("12939 Folkcrest Way", "12941 Folkcrest Way"), False)

# --- choosing ----------------------------------------------------------------
V = {"name": "Vazquez Sheet Metal", "street": "10 Oak St", "city": "Houston", "zip5": "77001",
     "phone": "+17135550100", "industry": "Roofing"}


def pick(vio, *ps, **kw):
    m = ls.choose(vio, ps, **kw)
    return (m.decision, m.reason, m.fill, m.place.place_id if m.place else None)


check("no results", pick(V), (ls.REJECT, "no_listing", False, None))
check("same name + city, other phone and street", pick(V, place("a", "Vazquez Sheet Metal", "9 Elm St, Houston, TX 77002, USA", "(713) 555-9999")),
      (ls.ACCEPT, "", True, "a"))
check("same name, no support: filled but reviewed", pick(V, place("a", "Vazquez Sheet Metal", "9 Elm St, Dallas, TX 75201, USA")),
      (ls.REVIEW, "name_only", True, "a"))
check("close name + phone", pick(V, place("a", "Vasquez Sheet Metal", "9 Elm St, Dallas, TX 75201, USA", "713-555-0100")),
      (ls.ACCEPT, "", True, "a"))
check("close name + city: shown, not used", pick(V, place("a", "Vasquez Sheet Metal", "9 Elm St, Houston, TX 77002, USA")),
      (ls.REVIEW, "close_name", False, "a"))
check("different name never used, even with the phone",
      pick(V, place("a", "Mason Road Sheet Metal", "10 Oak St, Houston, TX 77001, USA", "713-555-0100")),
      (ls.REJECT, "no_listing", False, "a"))
check("a later result can win", pick(V, place("a", "Mason Road", "1 A St, Houston, TX 77001, USA"),
                                     place("b", "Vazquez Sheet Metal", "10 Oak St, Houston, TX 77001, USA")),
      (ls.ACCEPT, "", True, "b"))
check("different trade", pick({**V, "name": "Tony Sons Gutters"},
                              place("a", "Tony & Sons Auto Repair", "9 Elm St, Houston, TX 77002, USA", types=["car_repair", "store"]))[:3],
      (ls.REVIEW, "different_trade", False))
check("closed", pick(V, place("a", "Vazquez Sheet Metal", "10 Oak St, Houston, TX 77001, USA", status="CLOSED_PERMANENTLY"))[:2],
      (ls.REVIEW, "closed"))
check("two namesakes in the same city", pick(V, place("a", "Vazquez Sheet Metal", "9 Elm St, Houston, TX 77002, USA", "713-555-1111"),
                                             place("b", "Vazquez Roofing", "8 Ash St, Houston, TX 77003, USA", "713-555-2222"))[:2],
      (ls.REVIEW, "several_listings"))

# --- confirmed is earned -----------------------------------------------------
OK = {"decision": ls.ACCEPT, "name": ls.SAME, "support": ["city"]}


def reasons(match, site, status, ind=None):
    return [q["reason"] for q in ls.open_questions(match, site, status, ind or {"reason": ""})]


check("listing + verified site", reasons(OK, "https://acmeroofing.com", "verified"), [])
check("rejected site", reasons(OK, "https://acmeroofing.com", "rejected"), ["site_rejected"])
check("dead site", reasons(OK, "https://acmeroofing.com", "none"), ["site_unreachable"])
check("blocked site has its own item", reasons(OK, "https://acmeroofing.com", "blocked"), [])
check("only a Facebook page", reasons({**OK, "support": ["street"]}, "https://m.facebook.com/x/", "none"), ["social_only"])
check("no site, area only", reasons(OK, None, "none"), ["no_website"])
check("no site, even when phone and street agree", reasons({**OK, "support": ["phone", "street"]}, None, "none"), ["no_website"])
check("VIO only", reasons({}, None, "none"), ["no_listing"])
check("industry", reasons(OK, "https://acmeroofing.com", "verified", {"reason": "industry_differs"}), ["industry_differs"])

# --- industry: website, then Google, then VIO --------------------------------
K = {"Roofing", "Painting", "Plumbing HVAC", "Construction - Residential"}


def ind(vio, site, google, *names):
    r = ls.settle_industry(vio, site, google, {"Roofing"}, K, names)
    return (r["value"], r["source"], r["reason"])


check("site agrees", ind("Roofing", {"primary": "Roofing"}, []), ("Roofing", "website", ""))
check("general builder that also roofs", ind("Roofing", {"primary": "Construction - Residential", "also": ["Roofing"]}, []), ("Roofing", "website", ""))
check("another trade that also roofs", ind("Roofing", {"primary": "Plumbing HVAC", "also": ["Roofing"]}, []), ("Plumbing HVAC", "website", "industry_differs"))
check("site differs", ind("Roofing", {"primary": "Plumbing HVAC", "also": []}, ["Roofing"]), ("Plumbing HVAC", "website", "industry_differs"))
check("site silent -> Google", ind("Roofing", {"primary": ""}, ["Roofing"]), ("Roofing", "google", ""))
check("VIO + the name says so", ind("Roofing", None, [], "Ibarra's Roofing"), ("Roofing", "vio", ""))
check("VIO alone", ind("Roofing", None, [], "Montroy Sheet Metal"), ("Roofing", "vio", "industry_unsupported"))
check("unmapped, nothing known", ind("MEDICAL EQUIP", None, []), (None, "vio", "industry_unknown"))
check("made-up label ignored", ind("Roofing", {"primary": "Wizardry"}, [], "Acme Roofing"), ("Roofing", "vio", ""))

# --- local search: website name, and names that don't match
check("site name used", ls.website_name(["Hof Roofing & Construction Parma"], "HOF Roofing & Construction LLC", ("Parma",)), "HOF Roofing & Construction")
check("other company's name never used", ls.website_name(["Khalil's Landscaping And Snow Removal"], "Cuyahoga Turf Co", ("Cleveland",)), "")
check("no site name", ls.website_name(["Acme Roofing"], None), "")


def member(status, outcome, **extra):
    return {"website_status": status, "root_domain": "x.com",
            "secondary_values": {"site_check": {"outcome": outcome, "google_name": "Khalil's", "site_name": "Cuyahoga Turf", **extra}}}


_mm = ls.site_mismatch([member("rejected", "fail", has_signal=True)]) or {}
check("rejected site flagged with both names", (_mm.get("reason"), _mm.get("google_name"), _mm.get("site_name"), _mm.get("has_signal")),
      ("site_rejected", "Khalil's", "Cuyahoga Turf", True))
check("accepted site under another name flagged", bool(ls.site_mismatch([member("verified", "name_differs")])), True)
check("matching site not flagged", ls.site_mismatch([member("verified", "pass")]), None)
check("one matching record settles it", ls.site_mismatch([member("rejected", "fail"), member("verified", "pass")]), None)
check("already in review not doubled", ls.site_mismatch([member("rejected", "review")]), None)
check("older run without a check", ls.site_mismatch([{"website_status": "rejected", "root_domain": "x.com", "secondary_values": None}]), None)

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
