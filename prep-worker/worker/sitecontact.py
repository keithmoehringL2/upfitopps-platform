"""Website-as-source-of-truth for a company's address + phone.

The Google listing gives a starting anchor (name, address, phone). A business
site may list one or several locations; AI picks the location that corresponds
to the listing (the royaltyroofs.com case: North Olmsted/Cleveland, not
Akron/Canton). This module is the pure decision layer: given the Google anchor
and the AI's parsed answer, choose the final address/phone, record where each
came from, and decide whether a human should review it.

Operator decisions (2026-12-11):
- No confident match but the site does list locations -> use the site's
  nearest/first location AND flag for review ("nearest site + flag").
- A confident match that disagrees with the listing -> trust the website value;
  flag only when the CITY differs ("flag only if different city").
- The site lists no address/phone at all -> keep the Google values, no flag.

The address moves as one block (street, unit, city, state, ZIP all from the same
source); the phone is separate, so a site that shows a phone but no street still
contributes its phone.
"""

from __future__ import annotations

from typing import Any, Optional

from . import cleanup, listing

# The address/phone fields carried on a source record.
CONTACT_FIELDS = ("street", "unit", "city", "state", "zip5", "phone")

# Provenance values stored in prep_source_records.contact_source.
SRC_GOOGLE = "google"
SRC_WEBSITE = "website"
SRC_WEBSITE_NEAREST = "website_nearest"


def _norm(s: Optional[str]) -> str:
    return (s or "").strip().lower()


def _clean(s: Any) -> str:
    return str(s).strip() if s is not None else ""


def _base(anchor: Optional[dict[str, Any]]) -> dict[str, str]:
    """The listing's own values as strings, without any PO box."""
    out = {f: _clean((anchor or {}).get(f)) for f in CONTACT_FIELDS}
    return {**out, "street": cleanup.strip_po_box(out["street"]), "unit": cleanup.strip_po_box(out["unit"])}


def _map_site_location(loc: dict[str, Any]) -> dict[str, str]:
    """Normalize an AI location object to our contact fields. Accepts common
    key spellings (zip/zip5/postal_code, phone/telephone)."""
    loc = loc or {}
    zip5 = _clean(loc.get("zip5") or loc.get("zip") or loc.get("postal_code") or loc.get("zip_code"))
    return {
        "street": cleanup.strip_po_box(_clean(loc.get("street") or loc.get("address") or loc.get("street_address"))),
        "unit": cleanup.strip_po_box(_clean(loc.get("unit") or loc.get("suite"))),
        "city": _clean(loc.get("city")),
        "state": _clean(loc.get("state")),
        "zip5": zip5[:5],
        "phone": _clean(loc.get("phone") or loc.get("telephone") or loc.get("tel")),
    }


def _uses_site_address(site: dict[str, str]) -> bool:
    """A site address is usable only with a street and somewhere to put it. A bare
    city ("Serving College Station") or a PO box (already stripped to no street) is
    nowhere a rep can visit."""
    return bool(site.get("street")) and bool(site.get("city") or site.get("zip5"))


def _merge_fields(site: dict[str, str], anchor: dict[str, Any]) -> dict[str, str]:
    """The address moves as one block, from the site or from the anchor, never a
    mix: one source's street in the other's city is an address nobody has. The
    anchor fills a gap only when it is the same street. Phone is on its own."""
    base = _base(anchor)
    out = dict(base)
    if _uses_site_address(site):
        same = listing.same_street(site.get("street"), base["street"])
        for f in ("street", "unit", "city", "state", "zip5"):
            out[f] = site.get(f) or (base[f] if same or f == "state" else "")
    out["phone"] = site.get("phone") or base["phone"]
    return out


def decide_site_contact(anchor: dict[str, Any], ai_result: Optional[dict[str, Any]]) -> dict[str, Any]:
    """Decide the final address/phone from the Google anchor + the AI answer.

    anchor: the record's current (Google-origin) {street,unit,city,state,zip5,phone}.
    ai_result: parsed AI JSON, or None when the AI gave nothing usable.

    Returns {chosen: {CONTACT_FIELDS}, source, flag: bool, reason, review: bool}.
    """
    anchor = anchor or {}
    base = _base(anchor)

    if not ai_result:
        return {"chosen": base, "source": SRC_GOOGLE, "flag": False, "reason": "ai_unavailable"}

    locations_on_site = bool(ai_result.get("locations_on_site"))
    site = _map_site_location(ai_result.get("matched") or ai_result.get("location") or {})
    has_address = _uses_site_address(site)
    has_site_values = has_address or bool(site.get("phone"))

    # Nothing usable on the site -> keep Google, no flag.
    if not locations_on_site or not has_site_values:
        return {"chosen": base, "source": SRC_GOOGLE, "flag": False, "reason": "no_site_locations"}

    chosen = _merge_fields(site, anchor)

    if ai_result.get("match_found"):
        # Confident match: trust the website; flag only when the city differs.
        diff_city = bool(has_address and _norm(site.get("city")) and _norm(site.get("city")) != _norm(anchor.get("city")))
        return {
            "chosen": chosen,
            "source": SRC_WEBSITE,
            "flag": diff_city,
            "reason": "site_diff_city" if diff_city else "site_match",
        }

    # Locations exist but none clearly matches: use the nearest/first + flag.
    return {
        "chosen": chosen,
        "source": SRC_WEBSITE_NEAREST,
        "flag": has_address,  # only its phone was used: the address is still the listing's
        "reason": "site_nearest_no_match",
    }


REASON_OUT_OF_REGION = "site_out_of_region"


def keep_in_region(decision: dict[str, Any], anchor: dict[str, Any], allowed: set[str]) -> dict[str, Any]:
    """Guard a website-chosen address against the run's region.

    A national brand's site often lists only its headquarters (Leafguard's
    Lenexa, KS office for a Houston run). When the website's address is outside
    the allowed states but the Google listing (the anchor) is inside them, keep
    Google's address and phone. Either way an out-of-region pick is flagged for
    review. No region, or a site address inside it, leaves the decision alone.
    """
    from . import region  # local import: region imports cleanup, not sitecontact

    if not allowed or decision.get("source") == SRC_GOOGLE:
        return decision
    site_state = region.valid_state((decision.get("chosen") or {}).get("state"))
    if not site_state or site_state in allowed:
        return decision
    base = _base(anchor)
    google_in_region = region.valid_state(base.get("state")) in allowed and bool(base.get("street"))
    if google_in_region:
        return {"chosen": base, "source": SRC_GOOGLE, "flag": True, "reason": REASON_OUT_OF_REGION}
    return {**decision, "flag": True, "reason": REASON_OUT_OF_REGION}


# --- AI prompt builders ------------------------------------------------------

SITE_LOCATION_SYSTEM = (
    "You match a business's Google listing to the correct location on its own "
    "website. Businesses sometimes list several offices/locations. Return only "
    "JSON."
)


def site_location_prompt(anchor: dict[str, Any], page_text: str, max_chars: int = 12000) -> str:
    """Build the user prompt: the Google anchor + the site's text."""
    a = anchor or {}
    anchor_lines = "\n".join(
        [
            f"name: {_clean(a.get('name'))}",
            f"street: {_clean(a.get('street'))}",
            f"city: {_clean(a.get('city'))}",
            f"state: {_clean(a.get('state'))}",
            f"zip: {_clean(a.get('zip5'))}",
            f"phone: {_clean(a.get('phone'))}",
        ]
    )
    text = (page_text or "")[:max_chars]
    return (
        "A business's Google listing (the ANCHOR) is below, followed by text from "
        "its website. Find the location on the website that corresponds to the "
        "ANCHOR listing.\n\n"
        "Rules:\n"
        "- If the site lists several locations, choose the ONE that matches the "
        "anchor's city/area or phone.\n"
        "- If one clearly corresponds, set match_found=true and return that "
        "location's address and phone.\n"
        "- If the site lists locations but NONE clearly corresponds to the anchor, "
        "return the geographically NEAREST one and set match_found=false.\n"
        "- If the site shows no address or phone at all, set locations_on_site=false.\n"
        "- A PO Box is never an address: return the street address instead, or leave "
        "street blank if the site shows only a PO Box.\n"
        "- Copy address/phone exactly as written on the site; do not invent values.\n\n"
        "Return JSON only:\n"
        '{"locations_on_site": bool, "multiple_locations": bool, "match_found": bool, '
        '"matched": {"street": str, "unit": str, "city": str, "state": str, "zip5": str, "phone": str}, '
        '"confidence": "high|medium|low", "reason": str}\n\n'
        f"ANCHOR:\n{anchor_lines}\n\nWEBSITE TEXT:\n{text}\n"
    )
