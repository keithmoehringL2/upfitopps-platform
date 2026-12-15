"""Vendor adapter factory.

Each category is selected by an environment variable and defaults to the offline
stub, so the worker runs end-to-end with no API keys until the pilot (Piece 20)
chooses and wires the real vendor:

    PREP_ADDRESS_ADAPTER = stub | smarty      (default stub)
    PREP_PLACES_ADAPTER  = stub | google      (default stub)
    PREP_AI_ADAPTER      = stub | anthropic   (default stub)
    PREP_WEBSITE_ADAPTER = stub | httpx        (default stub)
"""

from __future__ import annotations

import os

from .base import AddressChecker, AiProvider, PlacesProvider, WebsiteFetcher


def _pick(env_var: str, default: str) -> str:
    return os.environ.get(env_var, default).strip().lower()


def get_address_checker() -> AddressChecker:
    choice = _pick("PREP_ADDRESS_ADAPTER", "stub")
    if choice == "smarty":
        from .address import SmartyAddressChecker

        return SmartyAddressChecker()
    from .address import StubAddressChecker

    return StubAddressChecker()


def get_places() -> PlacesProvider:
    choice = _pick("PREP_PLACES_ADAPTER", "stub")
    if choice == "google":
        from .places import GooglePlaces

        return GooglePlaces()
    from .places import StubPlaces

    return StubPlaces()


def get_ai() -> AiProvider:
    choice = _pick("PREP_AI_ADAPTER", "stub")
    if choice == "anthropic":
        from .ai import AnthropicAi

        return AnthropicAi()
    from .ai import StubAi

    return StubAi()


def get_website_fetcher() -> WebsiteFetcher:
    choice = _pick("PREP_WEBSITE_ADAPTER", "stub")
    if choice == "httpx":
        from .website import HttpxWebsiteFetcher

        return HttpxWebsiteFetcher()
    from .website import StubWebsiteFetcher

    return StubWebsiteFetcher()


def get_website_renderer() -> WebsiteFetcher:
    """The JS render fallback (SH-5). Defaults to stub so offline runs need no
    browser; set PREP_WEBSITE_RENDERER=playwright to use headless Chromium."""
    choice = _pick("PREP_WEBSITE_RENDERER", "stub")
    if choice == "playwright":
        from .website import PlaywrightWebsiteFetcher

        return PlaywrightWebsiteFetcher()
    from .website import StubWebsiteFetcher

    return StubWebsiteFetcher()


__all__ = [
    "get_address_checker",
    "get_places",
    "get_ai",
    "get_website_fetcher",
    "get_website_renderer",
]
