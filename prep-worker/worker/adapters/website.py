"""Website-fetch adapters. Stub (offline) + httpx (real, plain fetch).

The httpx adapter is the plain-fetch path. JavaScript-heavy sites that return
little text fall back to a headless browser (Playwright) in Piece 14; that
renderer will be a second WebsiteFetcher behind the same Protocol.
"""

from __future__ import annotations

from .base import FetchResult, WebsiteFetcher

_USER_AGENT = "UpfitOutreachPrepBot/0.1 (+https://upfitoutreach.com/bot)"


class StubWebsiteFetcher:
    """Deterministic, offline. Builds a small page from the URL's domain — name,
    a phone, an address, and nav links — so the crawl/verify flow (SH-4/5/6) is
    exercisable without network."""

    def fetch(self, url: str) -> FetchResult:
        from urllib.parse import urlparse

        host = urlparse(url if "://" in url else "https://" + url).netloc or url
        label = (host.split(".")[0] if host else "stub") or "stub"
        name = label.replace("-", " ").title() or "Stub Co"
        html = (
            f"<!doctype html><html><head><title>{name} | Home</title></head><body>"
            f"<h1>{name}</h1>"
            f"<p>Welcome to {name}. Call us at (216) 555-1212 or visit "
            f"123 Main St, Cleveland, OH 44101.</p>"
            f'<nav><a href="/about">About Us</a> <a href="/contact">Contact</a> '
            f'<a href="/services">Services</a></nav>'
            f"<p>{name} has served the community for years with quality work.</p>"
            f"</body></html>"
        )
        return FetchResult(
            url=url,
            status_code=200,
            text=html,
            final_url=url,
            content_type="text/html",
            rendered=False,
            ok=True,
            raw={"adapter": "stub"},
        )


class HttpxWebsiteFetcher:
    """Real adapter — plain HTTP GET via httpx, following redirects. No JS
    rendering (that is the Playwright fallback, Piece 14)."""

    def __init__(self, timeout_s: float = 15.0) -> None:
        self._timeout = timeout_s

    def fetch(self, url: str) -> FetchResult:
        import httpx  # lazy

        try:
            resp = httpx.get(
                url,
                timeout=self._timeout,
                follow_redirects=True,
                headers={"User-Agent": _USER_AGENT},
            )
        except httpx.HTTPError as exc:
            return FetchResult(url=url, status_code=0, ok=False, raw={"adapter": "httpx", "error": repr(exc)})

        content_type = resp.headers.get("content-type", "")
        is_html = "html" in content_type.lower()
        return FetchResult(
            url=url,
            status_code=resp.status_code,
            text=resp.text if is_html else "",
            final_url=str(resp.url),
            content_type=content_type,
            rendered=False,
            ok=resp.is_success and is_html,
            raw={"adapter": "httpx"},
        )


class PlaywrightWebsiteFetcher:
    """Render fallback for JavaScript-heavy sites — Chromium via Playwright.
    Returns the rendered DOM HTML (rendered=True). Validated in the pilot; reads
    nothing from the environment. Lazy-imports playwright so plain-fetch runs need
    nothing installed."""

    def __init__(self, timeout_ms: int = 20000) -> None:
        self._timeout = timeout_ms

    def fetch(self, url: str) -> FetchResult:
        from playwright.sync_api import sync_playwright  # lazy

        try:
            with sync_playwright() as p:
                browser = p.chromium.launch(headless=True)
                try:
                    page = browser.new_page(user_agent=_USER_AGENT)
                    resp = page.goto(url, timeout=self._timeout, wait_until="networkidle")
                    html = page.content()
                    status = resp.status if resp else 0
                    final_url = page.url
                finally:
                    browser.close()
        except Exception as exc:  # pragma: no cover - network/runtime
            return FetchResult(url=url, status_code=0, ok=False, rendered=True, raw={"adapter": "playwright", "error": repr(exc)})

        return FetchResult(
            url=url,
            status_code=status,
            text=html,
            final_url=final_url,
            content_type="text/html",
            rendered=True,
            ok=200 <= status < 400,
            raw={"adapter": "playwright"},
        )


def _assert_impl() -> None:
    _a: WebsiteFetcher = StubWebsiteFetcher()
    _b: WebsiteFetcher = HttpxWebsiteFetcher()
    _c: WebsiteFetcher = PlaywrightWebsiteFetcher()
    del _a, _b, _c
