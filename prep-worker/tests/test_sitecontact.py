"""Tests for worker.sitecontact (website-as-source-of-truth decision logic)."""

from __future__ import annotations

from worker import sitecontact as sc

ANCHOR = {
    "name": "Royalty Roofs",
    "street": "123 Google St",
    "unit": "",
    "city": "North Olmsted",
    "state": "OH",
    "zip5": "44070",
    "phone": "(216) 000-1111",
}

_passed = 0
_failed = 0


def check(name, cond):
    global _passed, _failed
    if cond:
        _passed += 1
    else:
        _failed += 1
        print(f"FAIL: {name}")


# --- confident match, same city -> website, no flag ---
r = sc.decide_site_contact(
    ANCHOR,
    {
        "locations_on_site": True,
        "match_found": True,
        "matched": {"street": "27200 Lorain Rd", "city": "North Olmsted", "state": "OH", "zip5": "44070", "phone": "440-555-2222"},
    },
)
check("match_same_city source", r["source"] == sc.SRC_WEBSITE)
check("match_same_city no flag", r["flag"] is False)
check("match_same_city uses site street", r["chosen"]["street"] == "27200 Lorain Rd")
check("match_same_city uses site phone", r["chosen"]["phone"] == "440-555-2222")
check("match_same_city reason", r["reason"] == "site_match")

# --- confident match, different city -> website, flagged ---
r = sc.decide_site_contact(
    ANCHOR,
    {
        "locations_on_site": True,
        "match_found": True,
        "matched": {"street": "1 Akron Way", "city": "Akron", "state": "OH", "zip5": "44301", "phone": "330-555-3333"},
    },
)
check("match_diff_city source", r["source"] == sc.SRC_WEBSITE)
check("match_diff_city flagged", r["flag"] is True)
check("match_diff_city reason", r["reason"] == "site_diff_city")
check("match_diff_city uses site city", r["chosen"]["city"] == "Akron")

# --- no confident match, but site has locations -> nearest + flag ---
r = sc.decide_site_contact(
    ANCHOR,
    {
        "locations_on_site": True,
        "match_found": False,
        "matched": {"street": "9 Faraway Rd", "city": "Toledo", "state": "OH", "zip5": "43604", "phone": "419-555-4444"},
    },
)
check("nearest source", r["source"] == sc.SRC_WEBSITE_NEAREST)
check("nearest flagged", r["flag"] is True)
check("nearest reason", r["reason"] == "site_nearest_no_match")
check("nearest uses site values", r["chosen"]["city"] == "Toledo")

# --- site shows no address/phone -> keep Google, no flag ---
r = sc.decide_site_contact(ANCHOR, {"locations_on_site": False, "match_found": False, "matched": {}})
check("no_locations source", r["source"] == sc.SRC_GOOGLE)
check("no_locations no flag", r["flag"] is False)
check("no_locations keeps google street", r["chosen"]["street"] == "123 Google St")
check("no_locations reason", r["reason"] == "no_site_locations")

# --- locations_on_site true but matched empty -> treated as no locations ---
r = sc.decide_site_contact(ANCHOR, {"locations_on_site": True, "match_found": True, "matched": {}})
check("empty_matched keeps google", r["source"] == sc.SRC_GOOGLE)
check("empty_matched no flag", r["flag"] is False)

# --- field-by-field: site has phone only -> keep google address, take site phone ---
r = sc.decide_site_contact(
    ANCHOR,
    {"locations_on_site": True, "match_found": True, "matched": {"phone": "216-555-9999"}},
)
check("field_fill source", r["source"] == sc.SRC_WEBSITE)
check("field_fill keeps google street", r["chosen"]["street"] == "123 Google St")
check("field_fill takes site phone", r["chosen"]["phone"] == "216-555-9999")
check("field_fill no flag same city (site city blank)", r["flag"] is False)

# --- alternate key spellings (zip, address, telephone) ---
r = sc.decide_site_contact(
    ANCHOR,
    {"locations_on_site": True, "match_found": True,
     "matched": {"address": "5 Main", "city": "North Olmsted", "zip": "44070-1234", "telephone": "216-555-0000"}},
)
check("altkeys street", r["chosen"]["street"] == "5 Main")
check("altkeys zip truncated", r["chosen"]["zip5"] == "44070")
check("altkeys phone", r["chosen"]["phone"] == "216-555-0000")

# --- AI unavailable -> keep Google ---
r = sc.decide_site_contact(ANCHOR, None)
check("ai_none source", r["source"] == sc.SRC_GOOGLE)
check("ai_none reason", r["reason"] == "ai_unavailable")

# --- prompt builder includes anchor + text ---
p = sc.site_location_prompt(ANCHOR, "Welcome to our Cleveland office")
check("prompt has anchor city", "North Olmsted" in p)
check("prompt has site text", "Cleveland office" in p)
check("prompt asks json", "locations_on_site" in p)

print(f"\ntest_sitecontact: {_passed} passed, {_failed} failed")
if _failed:
    raise SystemExit(1)
