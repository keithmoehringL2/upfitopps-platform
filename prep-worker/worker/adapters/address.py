"""Address-check adapters. Stub (offline) + Smarty (real, US Street Address API)."""

from __future__ import annotations

import os

from .base import AddressChecker, AddressQuery, AddressResult
from .http_retry import call_with_retry


class StubAddressChecker:
    """Deterministic, offline. Upper-cases the input as a stand-in for USPS
    standardization (abbreviated + uppercase, the form SH-2 then title-cases for
    display). Marks a result 'matched' when street and ZIP are present."""

    def check(self, query: AddressQuery) -> AddressResult:
        street = " ".join(query.street.upper().split())
        zip5 = query.zip.strip()[:5]
        matched = bool(street and zip5)
        return AddressResult(
            standardized_street=street,
            city=query.city.upper().strip(),
            state=query.state.upper().strip()[:2],
            zip5=zip5,
            unit=query.unit.upper().strip(),
            rdi="unknown",
            deliverable=matched,
            multi_unit=bool(query.unit.strip()),
            matched=matched,
            raw={"adapter": "stub"},
        )


class SmartyAddressChecker:
    """Real adapter — Smarty US Street Address API (CASS-certified, USPS
    standardization + RDI + DPV). Validate in the pilot. Reads SMARTY_AUTH_ID /
    SMARTY_AUTH_TOKEN from the environment."""

    _URL = "https://us-street.api.smarty.com/street-address"

    def __init__(self) -> None:
        self._auth_id = os.environ.get("SMARTY_AUTH_ID", "")
        self._auth_token = os.environ.get("SMARTY_AUTH_TOKEN", "")

    def check(self, query: AddressQuery) -> AddressResult:
        import httpx  # lazy so stub-only runs need no httpx

        # Credentials go in a Basic auth header, not the query string, so they
        # never show up in error messages or logs (httpx errors print the URL).
        params = {
            "street": query.street,
            "city": query.city,
            "state": query.state,
            "zipcode": query.zip,
            "candidates": "1",
            "match": "strict",
        }
        if query.unit:
            params["secondary"] = query.unit

        def _do():
            resp = httpx.get(self._URL, params=params, auth=(self._auth_id, self._auth_token), timeout=15.0)
            resp.raise_for_status()
            return resp.json()

        candidates = call_with_retry(_do, "address check")
        if not candidates:
            return AddressResult(
                standardized_street=query.street,
                city=query.city,
                state=query.state,
                zip5=query.zip[:5],
                matched=False,
                raw={"adapter": "smarty", "candidates": 0},
            )

        c = candidates[0]
        comps = c.get("components", {})
        meta = c.get("metadata", {})
        analysis = c.get("analysis", {})
        return AddressResult(
            standardized_street=c.get("delivery_line_1", query.street),
            city=comps.get("city_name", query.city),
            state=comps.get("state_abbreviation", query.state),
            zip5=comps.get("zipcode", query.zip[:5]),
            zip4=comps.get("plus4_code", ""),
            unit=comps.get("secondary_number", query.unit),
            rdi=(meta.get("rdi") or "unknown").lower(),
            deliverable=analysis.get("dpv_match_code", "") in ("Y", "S", "D"),
            multi_unit=bool(comps.get("secondary_number")),
            lat=meta.get("latitude"),
            lng=meta.get("longitude"),
            matched=True,
            raw=c,
        )


def _assert_impl() -> None:
    _a: AddressChecker = StubAddressChecker()
    _b: AddressChecker = SmartyAddressChecker()
    del _a, _b
