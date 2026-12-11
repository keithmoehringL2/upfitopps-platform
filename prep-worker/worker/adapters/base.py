"""Vendor adapter interfaces + shared request/response types.

Four categories the pipeline depends on: address check, Google Places, AI, and
website fetch. Each has a Protocol here, an offline Stub (the default, so the
worker runs with no API keys), and one real adapter wired to a concrete vendor
(address → Smarty, places → Google Places, ai → Anthropic, website → httpx).
The concrete vendor/library is validated and chosen during the pilot (Piece 20);
until then the factory in __init__.py returns stubs.

No vendor SDK is imported in this module — real adapters import their client
lazily so stub-only runs need nothing installed.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Optional, Protocol, runtime_checkable


# ── Address check (SH-3) ─────────────────────────────────────────────────────
@dataclass(frozen=True)
class AddressQuery:
    street: str
    city: str = ""
    state: str = ""
    zip: str = ""
    unit: str = ""


@dataclass(frozen=True)
class AddressResult:
    standardized_street: str
    city: str
    state: str
    zip5: str
    zip4: str = ""
    unit: str = ""
    # residential / commercial / unknown (USPS RDI)
    rdi: str = "unknown"
    # deliverable per the vendor's delivery-point validation
    deliverable: bool = False
    multi_unit: bool = False
    lat: Optional[float] = None
    lng: Optional[float] = None
    matched: bool = False
    raw: dict[str, Any] = field(default_factory=dict)


@runtime_checkable
class AddressChecker(Protocol):
    def check(self, query: AddressQuery) -> AddressResult: ...


# ── Google Places (SH-8) ─────────────────────────────────────────────────────
@dataclass(frozen=True)
class PlaceResult:
    place_id: str
    name: str
    formatted_address: str = ""
    lat: Optional[float] = None
    lng: Optional[float] = None
    types: tuple[str, ...] = ()
    website: str = ""
    phone: str = ""
    business_status: str = ""
    review_count: int = 0
    raw: dict[str, Any] = field(default_factory=dict)


@runtime_checkable
class PlacesProvider(Protocol):
    def search_text(
        self, query: str, lat: Optional[float] = None, lng: Optional[float] = None, radius_m: Optional[int] = None
    ) -> list[PlaceResult]: ...

    def get_details(self, place_id: str) -> Optional[PlaceResult]: ...


# ── AI (SH-7 name band, SH-9 contact extraction) ─────────────────────────────
@dataclass(frozen=True)
class AiRequest:
    purpose: str
    prompt: str
    system: str = ""
    model: str = ""
    max_tokens: int = 1024


@dataclass(frozen=True)
class AiResult:
    text: str
    model: str
    input_tokens: int = 0
    output_tokens: int = 0
    raw: dict[str, Any] = field(default_factory=dict)


@runtime_checkable
class AiProvider(Protocol):
    def complete(self, request: AiRequest) -> AiResult: ...


# ── Website fetch (SH-4/SH-5/SH-6) ───────────────────────────────────────────
@dataclass(frozen=True)
class FetchResult:
    url: str
    status_code: int
    text: str = ""
    final_url: str = ""
    content_type: str = ""
    rendered: bool = False  # True if a headless browser rendered it (Piece 14)
    ok: bool = False
    raw: dict[str, Any] = field(default_factory=dict)


@runtime_checkable
class WebsiteFetcher(Protocol):
    def fetch(self, url: str) -> FetchResult: ...
