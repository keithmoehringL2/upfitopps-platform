"""SH-5/SH-6 crawl helpers: pure HTML/URL parsing + website-status logic.

No DB, no network — stdlib only (html.parser, re, urllib.parse), so it unit-tests
offline. The website_crawl stage handler (handlers.py) drives the fetcher/cache
around these. Page-type keywords default to the PRD appendix-E table and are
overridden by the versioned prep_page_keywords list when present.
"""

from __future__ import annotations

import re
from html.parser import HTMLParser
from typing import Optional
from urllib.parse import urljoin, urlparse

from .cleanup import collapse_ws, normalize_phone, root_domain

# PRD appendix E — link text / URL contains. "services" also takes the industry's
# service words at runtime; those are appended from the service_lists reference.
DEFAULT_PAGE_KEYWORDS: dict[str, list[str]] = {
    "contact": ["contact", "contact-us", "get-in-touch", "reach-us"],
    "about": ["about", "our-story", "history", "who-we-are"],
    "team": ["team", "staff", "our-people", "meet-the-team", "leadership"],
    "services": ["services", "what-we-do"],
    "locations": ["locations", "offices", "branches", "find-us"],
    "areas_served": ["service-area", "areas-we-serve", "communities", "cities"],
}

# Common URLs tried when a type isn't found via links/sitemap (PRD appendix E order).
COMMON_PATHS = ["/contact", "/contact-us", "/about", "/team"]

MAX_PAGES = 15


# ── HTML parsing ─────────────────────────────────────────────────────────────
class _LinkParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.links: list[tuple[str, str]] = []  # (href, link_text)
        self._href: Optional[str] = None
        self._text: list[str] = []

    def handle_starttag(self, tag, attrs):
        if tag == "a":
            href = dict(attrs).get("href")
            if href:
                self._href = href
                self._text = []

    def handle_data(self, data):
        if self._href is not None:
            self._text.append(data)

    def handle_endtag(self, tag):
        if tag == "a" and self._href is not None:
            self.links.append((self._href, collapse_ws("".join(self._text))))
            self._href = None
            self._text = []


class _TextParser(HTMLParser):
    _SKIP = {"script", "style", "noscript", "head"}

    def __init__(self) -> None:
        super().__init__()
        self._chunks: list[str] = []
        self._skip_depth = 0

    def handle_starttag(self, tag, attrs):
        if tag in self._SKIP:
            self._skip_depth += 1

    def handle_endtag(self, tag):
        if tag in self._SKIP and self._skip_depth > 0:
            self._skip_depth -= 1

    def handle_data(self, data):
        if self._skip_depth == 0:
            self._chunks.append(data)

    def text(self) -> str:
        return collapse_ws(" ".join(self._chunks))


def strip_nul(text: Optional[str]) -> str:
    """Postgres text can't hold NUL (0x00) bytes; some sites serve them (binary
    junk or a mis-declared encoding). Drop them before storing a page."""
    return (text or "").replace("\x00", "")


def extract_text(html: str) -> str:
    p = _TextParser()
    try:
        p.feed(html)
    except Exception:
        return collapse_ws(re.sub(r"<[^>]+>", " ", html))
    return p.text()


def extract_title(html: str) -> str:
    m = re.search(r"<title[^>]*>(.*?)</title>", html, re.IGNORECASE | re.DOTALL)
    return collapse_ws(m.group(1)) if m else ""


_MAILTO_RE = re.compile(r"mailto:([^\"'?>\s]+)", re.IGNORECASE)
_EMAIL_RE = re.compile(r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}")
_EMAIL_JUNK_SUFFIXES = (".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp", ".css", ".js")
_EMAIL_JUNK_DOMAINS = {
    "example.com", "example.org", "domain.com", "email.com", "yourdomain.com",
    "yourcompany.com", "company.com", "sentry.io", "wixpress.com", "sentry.wixpress.com",
}


def extract_emails(html: str, text: str = "") -> list[str]:
    """Emails from mailto: links (read from the HTML, since extract_text strips
    them) plus any address written as visible text. Pass the page's VISIBLE text
    as `text` so the plain-@ scan skips <script>/<style>/JSON noise; when omitted
    it falls back to scanning the HTML. Lowercased, de-duplicated (order kept),
    with placeholder/asset junk dropped."""
    if not html and not text:
        return []
    found = [m.split("?", 1)[0] for m in _MAILTO_RE.findall(html)]
    found.extend(_EMAIL_RE.findall(text or html))
    out: list[str] = []
    seen: set[str] = set()
    for e in found:
        e = e.strip().strip(".,;:").lower()
        if not _EMAIL_RE.fullmatch(e):
            continue
        dom = e.split("@", 1)[1]
        if dom in _EMAIL_JUNK_DOMAINS or dom.endswith(_EMAIL_JUNK_SUFFIXES):
            continue
        if e in seen:
            continue
        seen.add(e)
        out.append(e)
    return out


def extract_links(html: str, base_url: str) -> list[tuple[str, str]]:
    """Absolute, same-registered-domain links as (url, link_text). Fragments and
    non-http(s) schemes dropped; de-duplicated, order preserved."""
    base_domain = root_domain(base_url)
    p = _LinkParser()
    try:
        p.feed(html)
    except Exception:
        return []
    out: list[tuple[str, str]] = []
    seen: set[str] = set()
    for href, text in p.links:
        if not href or href.startswith(("#", "mailto:", "tel:", "javascript:")):
            continue
        absu = urljoin(base_url, href).split("#", 1)[0]
        if not absu.startswith(("http://", "https://")):
            continue
        if root_domain(absu) != base_domain:
            continue
        if absu in seen:
            continue
        seen.add(absu)
        out.append((absu, text))
    return out


def parse_sitemap(xml: str, base_url: str) -> list[str]:
    base_domain = root_domain(base_url)
    urls: list[str] = []
    seen: set[str] = set()
    for m in re.finditer(r"<loc>\s*(.*?)\s*</loc>", xml, re.IGNORECASE | re.DOTALL):
        u = collapse_ws(m.group(1)).split("#", 1)[0]
        if u.startswith(("http://", "https://")) and root_domain(u) == base_domain and u not in seen:
            seen.add(u)
            urls.append(u)
    return urls


def common_urls(base_url: str) -> list[str]:
    parts = urlparse(base_url)
    origin = f"{parts.scheme}://{parts.netloc}"
    return [origin + p for p in COMMON_PATHS]


# ── page-type classification ─────────────────────────────────────────────────
def classify_page_type(url: str, link_text: str, keyword_map: dict[str, list[str]]) -> Optional[str]:
    hay = (urlparse(url).path + " " + (link_text or "")).lower()
    for page_type, keywords in keyword_map.items():
        for kw in keywords:
            if kw.lower() in hay:
                return page_type
    return None


# ── signals ──────────────────────────────────────────────────────────────────
def phone_on_page(text: str, phone: Optional[str]) -> bool:
    """True if the record's phone (its 10-digit NANP core) appears in the text."""
    e164 = normalize_phone(phone or "")
    if not e164:
        return False
    core = e164[-10:]
    return core in re.sub(r"\D", "", text)


def address_on_page(text: str, street: Optional[str], zip5: Optional[str]) -> bool:
    low = text.lower()
    if zip5 and zip5.strip() and zip5.strip()[:5] in re.sub(r"[^\d]", " ", text).split():
        return True
    if street and street.strip():
        # match the house-number + first street word (e.g. "123 main")
        toks = street.strip().split()
        if len(toks) >= 2 and f"{toks[0].lower()} {toks[1].lower()}" in low:
            return True
    return False


def needs_render(ok: bool, text: str, min_text_len: int = 200) -> bool:
    """A JS-heavy page returns little text on a plain fetch → re-fetch rendered."""
    return ok and len(extract_text(text)) < min_text_len


def pages_to_render(pages: list[dict]) -> list[dict]:
    """Stored pages worth re-reading in a browser when a site shows no phone or
    address: the home page, then one contact page. Pages already rendered aren't."""
    todo = [p for p in pages if not p["rendered"]]
    home = sorted((p for p in todo if urlparse(p["url"]).path in ("", "/")), key=lambda p: len(p["url"]))[:1]
    contact = [p for p in todo if p["page_type"] == "contact" and p not in home][:1]
    return home + contact


# Markers of an anti-bot / Cloudflare interstitial (the "Just a moment…" page).
# We DETECT these and decline the site (keep Google + flag review) — we never try
# to get past the challenge.
_BLOCK_MARKERS = (
    "just a moment",
    "cf-chl",
    "cf-browser-verification",
    "checking your browser before accessing",
    "enable javascript and cookies to continue",
    "attention required! | cloudflare",
    "/cdn-cgi/challenge-platform",
)


def is_block_page(status_code: int, text: str) -> bool:
    """True when a fetch returned an anti-bot challenge / access block rather than
    the real site: a 403/429, or an interstitial carrying a known challenge marker.
    Such a page must not be stored, rendered-past, or treated as the business site."""
    if status_code in (403, 429):
        return True
    low = (text or "").lower()
    return any(m in low for m in _BLOCK_MARKERS)


def website_status(crawled: bool, name_matches: bool, phone_or_address_on_site: bool) -> str:
    """SH-6. verified = name matches + phone/address on the site; name_only = name
    matches but neither; rejected = name doesn't match; none = no usable crawl."""
    if not crawled:
        return "none"
    if not name_matches:
        return "rejected"
    return "verified" if phone_or_address_on_site else "name_only"


# ── crawl planning ───────────────────────────────────────────────────────────
def plan_crawl_urls(
    home_url: str,
    home_links: list[tuple[str, str]],
    sitemap_urls: list[str],
    keyword_map: dict[str, list[str]],
    max_pages: int = MAX_PAGES,
) -> list[str]:
    """Ordered, de-duplicated crawl list (<= max_pages), two clicks deep:
    home → classified home-page links → sitemap pages of a needed type →
    common URLs. Home is always first."""
    ordered: list[str] = [home_url]
    seen: set[str] = {home_url}

    def add(u: str) -> None:
        if u and u not in seen and len(ordered) < max_pages:
            seen.add(u)
            ordered.append(u)

    for url, text in home_links:
        if classify_page_type(url, text, keyword_map):
            add(url)
    for url in sitemap_urls:
        if classify_page_type(url, "", keyword_map):
            add(url)
    for url in common_urls(home_url):
        add(url)
    return ordered[:max_pages]
