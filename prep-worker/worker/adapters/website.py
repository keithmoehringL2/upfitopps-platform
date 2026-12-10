"""Website-fetch adapters. Stub (offline) + httpx (real, plain fetch).

The httpx adapter is the plain-fetch path. JavaScript-heavy sites that return
little text fall back to a headless browser (Playwright) in Piece 14; that
renderer will be a second WebsiteFetcher behind the same Protocol.
"""

from __future__ import annotations

from .base import FetchResult, WebsiteFetcher

_USER_AGENT = "UpfitOutreachPrepBot/0.1 (+https://upfitoutreach.com/bot)"


class StubWebsiteFetcher:
    """Deterministic, offline. Returns a tiny canned page so discovery/crawl
    (SH-4/5/6) is runnable without network."""

    def fetch(self, url: str) -> FetchResult:
        html = (
            "<!doctype html><html><head><title>Stub Co</title>"
            '<meta property="og:site_name" content="Stub Co"></head>'
            "<body><h1>Stub Co</h1><p>Offline stub page.</p></body></html>"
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


def _assert_impl() -> None:
    _a: WebsiteFetcher = StubWebsiteFetcher()
    _b: WebsiteFetcher = HttpxWebsiteFetcher()
    del _a, _b
