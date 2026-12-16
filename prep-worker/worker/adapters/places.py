"""Google Places adapters. Stub (offline) + Google Places API (real, v1)."""

from __future__ import annotations

import hashlib
import os
from typing import Optional

from .base import PlaceResult, PlacesProvider
from .http_retry import call_with_retry


class StubPlaces:
    """Deterministic, offline. Returns one synthetic place per query so the
    search/discovery flow (LS-*) is runnable without network or an API key."""

    @staticmethod
    def _slug(query: str) -> str:
        word = ""
        for ch in query.strip().lower():
            if ch.isalnum():
                word += ch
            elif word:
                break
        return word or "stub"

    def search_text(
        self, query: str, lat: Optional[float] = None, lng: Optional[float] = None, radius_m: Optional[int] = None
    ) -> list[PlaceResult]:
        pid = "stub_" + hashlib.sha1(query.encode()).hexdigest()[:16]
        slug = self._slug(query)
        return [
            PlaceResult(
                place_id=pid,
                name=query.strip().title(),
                formatted_address="100 Main St, Anytown, OH 44101, USA",
                lat=lat if lat is not None else 41.4993,
                lng=lng if lng is not None else -81.6944,
                types=("establishment",),
                website=f"https://{slug}.com",
                business_status="OPERATIONAL",
                review_count=5,
                raw={"adapter": "stub"},
            )
        ]

    def get_details(self, place_id: str) -> Optional[PlaceResult]:
        return PlaceResult(
            place_id=place_id,
            name="Stub Place",
            formatted_address="100 Main St, Anytown, OH 44101, USA",
            lat=41.4993,
            lng=-81.6944,
            types=("establishment",),
            business_status="OPERATIONAL",
            review_count=5,
            raw={"adapter": "stub"},
        )


class GooglePlaces:
    """Real adapter — Google Places API (New, v1). Validate in the pilot. Reads
    GOOGLE_PLACES_API_KEY from the environment."""

    _SEARCH_URL = "https://places.googleapis.com/v1/places:searchText"
    _DETAILS_URL = "https://places.googleapis.com/v1/places/"
    _FIELDS = (
        "places.id,places.displayName,places.formattedAddress,places.location,"
        "places.types,places.websiteUri,places.nationalPhoneNumber,places.businessStatus,"
        "places.userRatingCount"
    )

    def __init__(self) -> None:
        self._key = os.environ.get("GOOGLE_PLACES_API_KEY", "")

    def _headers(self, field_mask: str) -> dict[str, str]:
        return {
            "Content-Type": "application/json",
            "X-Goog-Api-Key": self._key,
            "X-Goog-FieldMask": field_mask,
        }

    @staticmethod
    def _to_result(p: dict) -> PlaceResult:
        loc = p.get("location", {})
        return PlaceResult(
            place_id=p.get("id", ""),
            name=(p.get("displayName") or {}).get("text", ""),
            formatted_address=p.get("formattedAddress", ""),
            lat=loc.get("latitude"),
            lng=loc.get("longitude"),
            types=tuple(p.get("types", [])),
            website=p.get("websiteUri", ""),
            phone=p.get("nationalPhoneNumber", ""),
            business_status=p.get("businessStatus", ""),
            review_count=p.get("userRatingCount", 0) or 0,
            raw=p,
        )

    def search_text(
        self, query: str, lat: Optional[float] = None, lng: Optional[float] = None, radius_m: Optional[int] = None
    ) -> list[PlaceResult]:
        import httpx  # lazy

        body: dict = {"textQuery": query}
        if lat is not None and lng is not None:
            body["locationBias"] = {
                "circle": {"center": {"latitude": lat, "longitude": lng}, "radius": float(radius_m or 50000)}
            }
        def _do():
            resp = httpx.post(self._SEARCH_URL, headers=self._headers(self._FIELDS), json=body, timeout=20.0)
            resp.raise_for_status()
            return resp.json()

        data = call_with_retry(_do, "places search")
        return [self._to_result(p) for p in data.get("places", [])]

    def get_details(self, place_id: str) -> Optional[PlaceResult]:
        import httpx  # lazy

        fields = self._FIELDS.replace("places.", "")
        def _do():
            resp = httpx.get(self._DETAILS_URL + place_id, headers=self._headers(fields), timeout=20.0)
            resp.raise_for_status()
            return resp.json()

        return self._to_result(call_with_retry(_do, "places details"))


def _assert_impl() -> None:
    _a: PlacesProvider = StubPlaces()
    _b: PlacesProvider = GooglePlaces()
    del _a, _b
