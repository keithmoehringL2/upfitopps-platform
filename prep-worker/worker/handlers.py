"""Concrete stage handlers. Importing this module registers them (via @register).
__main__ imports it so the worker knows them. Piece 11 adds `clean_up` (SH-2).
"""

from __future__ import annotations

import hashlib
import logging
import re
from datetime import datetime, timedelta, timezone
from typing import Any

import psycopg

from . import cleanup, crawl
from .adapters import get_address_checker, get_places, get_website_fetcher, get_website_renderer
from .adapters.base import AddressQuery
from .stages import register

log = logging.getLogger("worker.handlers")


def _load_reference(conn: psycopg.Connection, settings_version_id: Any):
    """Versioned reference lists for a settings version (free-mail, industries, SIC)."""
    free: set[str] = set()
    industries: set[str] = set()
    sic: dict[str, str] = {}
    if settings_version_id is None:
        return free, industries, sic
    for row in conn.execute(
        "SELECT domain FROM prep_free_mail_domains WHERE settings_version_id=%s", (settings_version_id,)
    ).fetchall():
        free.add(row["domain"].lower())
    for row in conn.execute(
        "SELECT name FROM prep_industries WHERE settings_version_id=%s", (settings_version_id,)
    ).fetchall():
        industries.add(row["name"])
    for row in conn.execute(
        "SELECT sic, industry FROM prep_sic_mappings WHERE settings_version_id=%s", (settings_version_id,)
    ).fetchall():
        sic[row["sic"]] = row["industry"]
    return free, industries, sic


@register("clean_up")
def clean_up(conn: psycopg.Connection, job: dict[str, Any]) -> int:
    """SH-2: normalize a run's source records in place (name, address title-case,
    state, zip5, phone→E.164, root domain, industry). Returns the record count."""
    payload = job.get("payload") or {}
    run_id = payload.get("run_id") or job.get("run_id")

    run = conn.execute("SELECT settings_version_id FROM prep_runs WHERE id=%s", (run_id,)).fetchone()
    settings_version_id = run["settings_version_id"] if run else None
    _free, industries, sic = _load_reference(conn, settings_version_id)

    rows = conn.execute(
        "SELECT id, name, street, city, state, zip5, phone, website, industry "
        "FROM prep_source_records WHERE run_id=%s",
        (run_id,),
    ).fetchall()

    n = 0
    with conn.transaction():
        for r in rows:
            name = cleanup.normalize_name(r["name"]) or None
            street = cleanup.titlecase_address(r["street"]) or None
            city = cleanup.titlecase_name(cleanup.collapse_ws(r["city"] or "")) or None
            state = cleanup.normalize_state(r["state"]) or None
            zip5 = cleanup.normalize_zip(r["zip5"]) or None
            phone = cleanup.normalize_phone(r["phone"])
            root = cleanup.root_domain(r["website"])
            industry = cleanup.map_industry(r["industry"], industries, sic) or r["industry"]
            conn.execute(
                "UPDATE prep_source_records SET name=%s, street=%s, city=%s, state=%s, "
                "zip5=%s, phone=%s, root_domain=%s, industry=%s WHERE id=%s",
                (name, street, city, state, zip5, phone, root, industry, r["id"]),
            )
            n += 1

    log.info("clean_up run=%s records=%s", run_id, n)
    return n


@register("address_check")
def address_check(conn: psycopg.Connection, job: dict[str, Any]) -> int:
    """SH-3: run each source record's address through the certified USPS vendor.
    On a match, overwrite the address with the standardized form (title-cased for
    display, abbreviations kept) and store RDI, multi-unit, lat/lng and the
    address_status outcome. No match → record address_status only. Returns the
    number of records processed (those with a street)."""
    payload = job.get("payload") or {}
    run_id = payload.get("run_id") or job.get("run_id")
    checker = get_address_checker()

    rows = conn.execute(
        "SELECT id, street, unit, city, state, zip5 FROM prep_source_records WHERE run_id=%s",
        (run_id,),
    ).fetchall()

    processed = 0
    matched = 0
    with conn.transaction():
        for r in rows:
            if not (r["street"] or "").strip():
                continue
            res = checker.check(
                AddressQuery(
                    street=r["street"] or "",
                    city=r["city"] or "",
                    state=r["state"] or "",
                    zip=r["zip5"] or "",
                    unit=r["unit"] or "",
                )
            )
            status = cleanup.classify_address(res.matched, res.deliverable)
            if res.matched:
                conn.execute(
                    "UPDATE prep_source_records SET street=%s, city=%s, state=%s, zip5=%s, "
                    "unit=%s, rdi=%s, multi_unit=%s, lat=COALESCE(%s, lat), lng=COALESCE(%s, lng), "
                    "address_status=%s WHERE id=%s",
                    (
                        cleanup.titlecase_address(res.standardized_street) or None,
                        cleanup.titlecase_name(cleanup.collapse_ws(res.city)) or None,
                        (res.state or "").upper()[:2] or None,
                        (res.zip5 or r["zip5"]) or None,
                        (res.unit or r["unit"]) or None,
                        res.rdi,
                        res.multi_unit,
                        res.lat,
                        res.lng,
                        status,
                        r["id"],
                    ),
                )
                matched += 1
            else:
                conn.execute(
                    "UPDATE prep_source_records SET address_status=%s WHERE id=%s",
                    (status, r["id"]),
                )
            processed += 1

    log.info("address_check run=%s processed=%s matched=%s", run_id, processed, matched)
    return processed


def _places_search_best(places, name: str, phone: str, city: str, state: str):
    """SH-8 query order: name + phone, then name + city/state. Never address alone."""
    if phone:
        hits = places.search_text(f"{name} {phone}")
        if hits:
            return hits[0]
    parts = [p for p in (name, city, state) if p]
    if len(parts) >= 2:  # need at least name + city; name alone is too broad
        hits = places.search_text(", ".join(parts))
        if hits:
            return hits[0]
    return None


@register("places_lookup")
def places_lookup(conn: psycopg.Connection, job: dict[str, Any]) -> int:
    """SH-8: for each source record without a Place ID, look it up (name+phone,
    then name+city) and attach place_id, coords, phone, website (if blank) and
    review count. Records that already carry a Place ID (e.g. local-search rows)
    are left alone. Returns the number matched to a place."""
    payload = job.get("payload") or {}
    run_id = payload.get("run_id") or job.get("run_id")
    places = get_places()

    rows = conn.execute(
        "SELECT id, name, phone, city, state, place_id FROM prep_source_records WHERE run_id=%s",
        (run_id,),
    ).fetchall()

    found = 0
    with conn.transaction():
        for r in rows:
            if r["place_id"]:
                continue
            name = (r["name"] or "").strip()
            if not name:
                continue
            res = _places_search_best(
                places, name, (r["phone"] or "").strip(), (r["city"] or "").strip(), (r["state"] or "").strip()
            )
            if res is None:
                continue
            conn.execute(
                "UPDATE prep_source_records SET place_id=%s, lat=COALESCE(lat, %s), lng=COALESCE(lng, %s), "
                "phone=COALESCE(NULLIF(phone, ''), %s), website=COALESCE(NULLIF(website, ''), %s), "
                "review_count=%s WHERE id=%s",
                (
                    res.place_id,
                    res.lat,
                    res.lng,
                    cleanup.normalize_phone(res.phone),
                    res.website or None,
                    res.review_count,
                    r["id"],
                ),
            )
            found += 1

    log.info("places_lookup run=%s found=%s", run_id, found)
    return found


@register("website_discovery")
def website_discovery(conn: psycopg.Connection, job: dict[str, Any]) -> int:
    """SH-4: choose a candidate website and set root_domain. Priority: the
    record's own URL → (contact email domains, applied at assembly once contacts
    exist) → Google listing → one name+city search. Verification/status is SH-6
    (Piece 14). Returns how many records got a usable website."""
    payload = job.get("payload") or {}
    run_id = payload.get("run_id") or job.get("run_id")
    places = get_places()

    rows = conn.execute(
        "SELECT id, name, city, state, website FROM prep_source_records WHERE run_id=%s",
        (run_id,),
    ).fetchall()

    set_count = 0
    with conn.transaction():
        for r in rows:
            candidates: list = [r["website"]]
            chosen = cleanup.pick_website(candidates)
            if chosen is None:
                name = (r["name"] or "").strip()
                if name:
                    parts = [p for p in (name, (r["city"] or "").strip(), (r["state"] or "").strip()) if p]
                    if len(parts) >= 2:
                        for h in places.search_text(", ".join(parts)):
                            if h.website:
                                candidates.append(h.website)
                        chosen = cleanup.pick_website(candidates)
            if chosen:
                conn.execute(
                    "UPDATE prep_source_records SET website=%s, root_domain=%s WHERE id=%s",
                    (chosen, cleanup.root_domain(chosen), r["id"]),
                )
                set_count += 1

    log.info("website_discovery run=%s set=%s", run_id, set_count)
    return set_count


def _load_page_keywords(conn: psycopg.Connection, settings_version_id: Any) -> dict[str, list[str]]:
    km: dict[str, list[str]] = {}
    if settings_version_id is not None:
        for row in conn.execute(
            "SELECT page_type, keyword FROM prep_page_keywords WHERE settings_version_id=%s",
            (settings_version_id,),
        ).fetchall():
            km.setdefault(row["page_type"], []).append(row["keyword"])
    return km or {k: list(v) for k, v in crawl.DEFAULT_PAGE_KEYWORDS.items()}


def _rescan_days(conn: psycopg.Connection, settings_version_id: Any) -> int:
    if settings_version_id is not None:
        row = conn.execute(
            "SELECT data FROM prep_settings_versions WHERE id=%s", (settings_version_id,)
        ).fetchone()
        if row and isinstance(row["data"], dict):
            return int((row["data"].get("website") or {}).get("rescanIntervalDays", 90))
    return 90


def _fetch_maybe_render(fetcher, renderer, url: str):
    """Plain fetch; re-fetch rendered when the page comes back JS-thin."""
    fr = fetcher.fetch(url)
    if crawl.needs_render(fr.ok, fr.text):
        rr = renderer.fetch(url)
        if rr.ok and len(rr.text) > len(fr.text):
            return rr
    return fr


def _crawl_domain(conn, domain, home_url, keyword_map, fetcher, renderer) -> int:
    home = _fetch_maybe_render(fetcher, renderer, home_url)
    if not home.ok:
        return 0
    base = home.final_url or home_url
    links = crawl.extract_links(home.text, base)
    sitemap = fetcher.fetch(f"https://{domain}/sitemap.xml")
    sitemap_urls = crawl.parse_sitemap(sitemap.text, base) if sitemap.ok else []
    plan = crawl.plan_crawl_urls(base, links, sitemap_urls, keyword_map)

    written = 0
    with conn.transaction():
        for url in plan:
            fr = home if url == base else _fetch_maybe_render(fetcher, renderer, url)
            if not fr.ok:
                continue
            text = crawl.extract_text(fr.text)
            page_type = crawl.classify_page_type(url, "", keyword_map)
            content_hash = hashlib.sha1(fr.text.encode("utf-8", "ignore")).hexdigest()
            conn.execute(
                "INSERT INTO prep_web_pages (root_domain, url, page_type, fetched_at, content_hash, content, rendered) "
                "VALUES (%s, %s, %s, now(), %s, %s, %s) "
                "ON CONFLICT (url) DO UPDATE SET page_type=EXCLUDED.page_type, fetched_at=now(), "
                "content_hash=EXCLUDED.content_hash, content=EXCLUDED.content, rendered=EXCLUDED.rendered",
                (domain, url, page_type, content_hash, text, fr.rendered),
            )
            written += 1
    return written


def _provisional_name_match(name: str, text: str) -> bool:
    """Rough name-on-site check for SH-6 now; SH-7 (Piece 15) replaces it with the
    scored/AI bands."""
    if not name:
        return False
    norm = cleanup.normalize_name(name).lower()
    low = text.lower()
    if norm and norm in low:
        return True
    toks = [t for t in re.split(r"[^a-z0-9]+", norm) if len(t) > 2]
    return bool(toks) and all(t in low for t in toks)


@register("website_crawl")
def website_crawl(conn: psycopg.Connection, job: dict[str, Any]) -> int:
    """SH-5 + SH-6. Cache-first per domain: if prep_web_pages has pages fetched
    within the rescan interval, reuse them; else crawl home + typed pages (<=~15,
    two deep) into the shared cache. Then set each record's website_status
    (verified/name_only/rejected/none). Returns the number of records statused."""
    payload = job.get("payload") or {}
    run_id = payload.get("run_id") or job.get("run_id")

    run = conn.execute("SELECT settings_version_id FROM prep_runs WHERE id=%s", (run_id,)).fetchone()
    sv = run["settings_version_id"] if run else None
    keyword_map = _load_page_keywords(conn, sv)
    cutoff = datetime.now(timezone.utc) - timedelta(days=_rescan_days(conn, sv))
    fetcher = get_website_fetcher()
    renderer = get_website_renderer()

    domains = [
        r["root_domain"]
        for r in conn.execute(
            "SELECT DISTINCT root_domain FROM prep_source_records "
            "WHERE run_id=%s AND root_domain IS NOT NULL AND root_domain <> ''",
            (run_id,),
        ).fetchall()
    ]

    crawled = 0
    for domain in domains:
        fresh = conn.execute(
            "SELECT 1 FROM prep_web_pages WHERE root_domain=%s AND fetched_at >= %s LIMIT 1",
            (domain, cutoff),
        ).fetchone()
        if fresh:
            continue  # cache hit — reuse existing pages
        rec = conn.execute(
            "SELECT website FROM prep_source_records WHERE run_id=%s AND root_domain=%s "
            "AND website IS NOT NULL AND website <> '' LIMIT 1",
            (run_id, domain),
        ).fetchone()
        home_url = rec["website"] if rec else f"https://{domain}/"
        _crawl_domain(conn, domain, home_url, keyword_map, fetcher, renderer)
        crawled += 1

    statused = 0
    with conn.transaction():
        for r in conn.execute(
            "SELECT id, name, root_domain, phone, street, zip5 FROM prep_source_records WHERE run_id=%s",
            (run_id,),
        ).fetchall():
            rd = r["root_domain"]
            pages = (
                conn.execute("SELECT content FROM prep_web_pages WHERE root_domain=%s", (rd,)).fetchall()
                if rd
                else []
            )
            if not pages:
                conn.execute(
                    "UPDATE prep_source_records SET website_status=%s WHERE id=%s", ("none", r["id"])
                )
                statused += 1
                continue
            text = " ".join((p["content"] or "") for p in pages)
            name_ok = _provisional_name_match(r["name"] or "", text)
            signal = crawl.phone_on_page(text, r["phone"]) or crawl.address_on_page(text, r["street"], r["zip5"])
            conn.execute(
                "UPDATE prep_source_records SET website_status=%s WHERE id=%s",
                (crawl.website_status(True, name_ok, signal), r["id"]),
            )
            statused += 1

    log.info("website_crawl run=%s domains_crawled=%s statused=%s", run_id, crawled, statused)
    return statused
