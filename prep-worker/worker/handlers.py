"""Concrete stage handlers. Importing this module registers them (via @register).
__main__ imports it so the worker knows them. Piece 11 adds `clean_up` (SH-2).
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
from collections import Counter
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

import psycopg

from . import cleanup, client, contacts, crawl, export, listing, matching, namecheck, priority, region, search, sitecontact, vio
from .adapters import get_address_checker, get_ai, get_places, get_website_fetcher, get_website_renderer
from .adapters.ai import STRONG_AI_MODEL
from .adapters.base import AddressQuery, AiRequest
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
        "SELECT id, name, street, unit, city, state, zip5, phone, website, industry "
        "FROM prep_source_records WHERE run_id=%s",
        (run_id,),
    ).fetchall()

    n = 0
    with conn.transaction():
        for r in rows:
            name = cleanup.normalize_name(r["name"]) or None
            street = cleanup.titlecase_address(cleanup.strip_po_box(r["street"])) or None
            unit = cleanup.strip_po_box(r["unit"]) or None
            city = cleanup.titlecase_name(cleanup.collapse_ws(r["city"] or "")) or None
            state = cleanup.normalize_state(r["state"]) or None
            zip5 = cleanup.normalize_zip(r["zip5"]) or None
            phone = cleanup.normalize_phone(r["phone"])
            root = cleanup.root_domain(r["website"])
            industry = cleanup.map_industry(r["industry"], industries, sic) or r["industry"]
            conn.execute(
                "UPDATE prep_source_records SET name=%s, street=%s, unit=%s, city=%s, state=%s, "
                "zip5=%s, phone=%s, root_domain=%s, industry=%s WHERE id=%s",
                (name, street, unit, city, state, zip5, phone, root, industry, r["id"]),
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
            # USPS will happily validate a PO box; keep the street we asked about.
            if res.matched and not cleanup.strip_po_box(res.standardized_street):
                status = "no_match"
            if res.matched and status != "no_match":
                conn.execute(
                    "UPDATE prep_source_records SET street=%s, city=%s, state=%s, zip5=%s, "
                    "unit=%s, rdi=%s, multi_unit=%s, lat=COALESCE(%s, lat), lng=COALESCE(%s, lng), "
                    "address_status=%s WHERE id=%s",
                    (
                        cleanup.titlecase_address(cleanup.strip_po_box(res.standardized_street)) or None,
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


# Open review items that keep a run in "review". The "unknown abbreviations" list
# (M2 vio_abbreviations) is hidden from reviewers, so it doesn't count.
_OPEN_REVIEWS_SQL = (
    "SELECT count(*) n FROM prep_review_items WHERE run_id=%s AND status='open' AND queue <> 'M5' "
    "AND coalesce(payload->>'kind', '') <> 'vio_abbreviations'"
)


def _run_target_states(conn: psycopg.Connection, run_id: Any) -> set[str]:
    row = conn.execute("SELECT target_states FROM prep_runs WHERE id=%s", (run_id,)).fetchone()
    return region.target_states(row["target_states"] if row else None)


def _places_search_best(places, name: str, phone: str, city: str, state: str, allowed: Optional[set[str]] = None):
    """SH-8 query order: name + phone, then name + city/state. Never address alone.
    Takes the first hit inside the allowed states (see worker.region); a hit in
    another state is skipped, never used."""
    allowed = allowed or set()

    def first_in_region(hits):
        return next((h for h in hits if region.in_region(h.formatted_address, allowed)), None)

    if phone:
        hit = first_in_region(places.search_text(f"{name} {phone}"))
        if hit:
            return hit
    parts = [p for p in (name, city, state) if p]
    if len(parts) >= 2:  # need at least name + city; name alone is too broad
        hit = first_in_region(places.search_text(", ".join(parts)))
        if hit:
            return hit
    return None


# prep_source_records.secondary_values for VIO records: the values we started
# from and everything decided about them, so later stages (and the review card)
# never have to guess where a value came from.
#   vio      the registration's own name, address, phone and industry
#   match    listing.Match as a dict; `listing` is Google's side of it
#   profile  the business name and trades its website shows (vio_profile)
#   industry listing.settle_industry's answer
_VIO_FIELDS = ("name", "street", "unit", "city", "state", "zip5", "phone", "industry")


def _vio_values(row: dict[str, Any]) -> dict[str, Any]:
    """The registration's own values, whatever has been filled in since."""
    return (row.get("secondary_values") or {}).get("vio") or {}


def _vio_match(row: dict[str, Any]) -> dict[str, Any]:
    return (row.get("secondary_values") or {}).get("match") or {}


def _known_names(row: dict[str, Any]) -> list[Optional[str]]:
    """Names a VIO company goes by: the registration's, then its Google listing's
    (only when the listing's details are used)."""
    m = _vio_match(row)
    google = (m.get("listing") or {}).get("name") if m.get("fill") else None
    return [_vio_values(row).get("name") or row.get("name"), google]


def _on_site(text: str, row: dict[str, Any]) -> bool:
    """The record's phone or address appears on the page. A VIO record may match
    on the registration's values or on Google's."""
    return any(
        crawl.phone_on_page(text, v.get("phone")) or crawl.address_on_page(text, v.get("street"), v.get("zip5"))
        for v in (row, _vio_values(row))
        if v
    )


@register("places_lookup")
def places_lookup(conn: psycopg.Connection, job: dict[str, Any]) -> int:
    """SH-8 for VIO records: find each registration's Google listing by NAME,
    backed up by phone, street, ZIP or city (worker.listing). Every in-region
    result of both searches (name + phone, name + city) is compared, not just the
    first. When the listing is the right one its address, phone and website
    replace the VIO values, which stay in secondary_values; a listing under a
    different name is never used. Returns the number of records filled."""
    payload = job.get("payload") or {}
    run_id = payload.get("run_id") or job.get("run_id")
    places = get_places()
    run_states = _run_target_states(conn, run_id)

    rows = conn.execute(
        "SELECT id, name, street, unit, city, state, zip5, phone, industry, place_id, name_truncated, "
        "secondary_values FROM prep_source_records WHERE run_id=%s",
        (run_id,),
    ).fetchall()

    found = 0
    with conn.transaction():
        for r in rows:
            name = (r["name"] or "").strip()
            if r["place_id"] or not name:
                continue
            vio_vals = {f: r[f] for f in _VIO_FIELDS}
            allowed = region.allowed_states(run_states, r["state"])
            hits: list = []
            m = listing.Match()
            queries = [f"{name} {r['phone']}"] if r["phone"] else []
            if r["city"] or r["state"]:  # name alone is too broad
                queries.append(", ".join(p for p in (name, r["city"], r["state"]) if p))
            for q in queries:
                hits += [h for h in places.search_text(q) if region.in_region(h.formatted_address, allowed)]
                m = listing.choose(vio_vals, hits, bool(r["name_truncated"]))
                if m.decision == listing.ACCEPT and m.name == listing.SAME and m.strong:
                    break  # nothing the second search finds could beat it

            snap = listing.snapshot(m.place) if m.place is not None else None
            sv = {
                **(r["secondary_values"] or {}),
                "vio": vio_vals,
                "match": {"decision": m.decision, "name": m.name, "support": m.support, "reason": m.reason,
                          "fill": m.fill, "listing": snap},
            }
            updates: dict[str, Any] = {"secondary_values": json.dumps(sv)}
            if m.fill and snap:
                updates.update({
                    "place_id": snap["place_id"], "lat": snap["lat"], "lng": snap["lng"],
                    "review_count": snap["review_count"], "website": snap["website"] or None,
                    "phone": snap["phone"] or r["phone"],
                })
                if snap["street"]:  # an address moves whole; a service-area listing has none
                    updates.update({
                        "street": cleanup.titlecase_address(snap["street"]), "unit": snap["unit"] or None,
                        "city": snap["city"] or None, "state": snap["state"] or None, "zip5": snap["zip5"] or None,
                    })
                found += 1
            conn.execute(
                f"UPDATE prep_source_records SET {', '.join(f'{k}=%s' for k in updates)} WHERE id=%s",
                (*updates.values(), r["id"]),
            )

    log.info("places_lookup run=%s found=%s", run_id, found)
    return found


@register("website_discovery")
def website_discovery(conn: psycopg.Connection, job: dict[str, Any]) -> int:
    """SH-4: choose a candidate website and set root_domain. Priority: the
    record's own URL → (contact email domains, applied at assembly once contacts
    exist) → Google listing → one name+city search, which only counts results
    under the company's own name. VIO records skip that search: places_lookup has
    already compared every result. Verification/status is SH-6 (Piece 14).
    Returns how many records got a usable website."""
    payload = job.get("payload") or {}
    run_id = payload.get("run_id") or job.get("run_id")
    places = get_places()
    run_states = _run_target_states(conn, run_id)

    rows = conn.execute(
        "SELECT id, label, name, city, state, website FROM prep_source_records WHERE run_id=%s",
        (run_id,),
    ).fetchall()

    set_count = 0
    with conn.transaction():
        for r in rows:
            candidates: list = [r["website"]]
            chosen = cleanup.pick_website(candidates)
            if chosen is None:
                name = (r["name"] or "").strip()
                if name and r["label"] != "vio":
                    parts = [p for p in (name, (r["city"] or "").strip(), (r["state"] or "").strip()) if p]
                    if len(parts) >= 2:
                        allowed = region.allowed_states(run_states, r["state"])
                        for h in places.search_text(", ".join(parts)):
                            if (
                                h.website
                                and region.in_region(h.formatted_address, allowed)
                                and listing.compare_names(name, h.name, (r["city"],)) != listing.DIFFERENT
                            ):
                                candidates.append(h.website)
                        chosen = cleanup.pick_website(candidates)
            if chosen:
                conn.execute(
                    "UPDATE prep_source_records SET website=%s, root_domain=%s WHERE id=%s",
                    (chosen, cleanup.root_domain(chosen), r["id"]),
                )
                set_count += 1
            elif r["website"] and r["label"] != "vio" and not cleanup.company_website(r["website"]):
                # Only a Facebook/YouTube/directory page: that isn't a website. (VIO
                # keeps it so the review card can show it; the export drops it.)
                conn.execute("UPDATE prep_source_records SET website=NULL, root_domain=NULL WHERE id=%s", (r["id"],))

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
    """Plain fetch; re-fetch rendered (real browser runs the page's own JS) when the
    page comes back JS-thin. Never render to get *past* an anti-bot challenge: if
    either the plain or rendered page is a block page, return it untouched."""
    fr = fetcher.fetch(url)
    if crawl.is_block_page(fr.status_code, fr.text):
        return fr
    if crawl.needs_render(fr.ok, fr.text):
        rr = renderer.fetch(url)
        if rr.ok and len(rr.text) > len(fr.text) and not crawl.is_block_page(rr.status_code, rr.text):
            return rr
    return fr


def _crawl_domain(conn, domain, home_url, keyword_map, fetcher, renderer) -> tuple[bool, int]:
    """Returns (blocked, pages_written). blocked=True means an anti-bot challenge
    blocked the site (nothing stored); the caller keeps Google + flags review."""
    home = _fetch_maybe_render(fetcher, renderer, home_url)
    if crawl.is_block_page(home.status_code, home.text):
        return True, 0
    if not home.ok:
        return False, 0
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
            # Store raw HTML — SH-7 reads metadata (title/og/schema/h1), SH-9 reads
            # extracted text. A blob backend can replace this via storage_path.
            page_type = crawl.classify_page_type(url, "", keyword_map)
            content = crawl.strip_nul(fr.text)  # a NUL byte fails the insert and the whole job
            content_hash = hashlib.sha1(content.encode("utf-8", "ignore")).hexdigest()
            conn.execute(
                "INSERT INTO prep_web_pages (root_domain, url, page_type, fetched_at, content_hash, content, rendered) "
                "VALUES (%s, %s, %s, now(), %s, %s, %s) "
                "ON CONFLICT (url) DO UPDATE SET page_type=EXCLUDED.page_type, fetched_at=now(), "
                "content_hash=EXCLUDED.content_hash, content=EXCLUDED.content, rendered=EXCLUDED.rendered",
                (domain, url, page_type, content_hash, content, fr.rendered),
            )
            written += 1
    return False, written


def _render_unproven(conn, run_id: Any, renderer) -> int:
    """A script-built site can look complete on a plain fetch yet leave out the
    phone and address its visitors see. Before a site is judged without either,
    open its home page (then a contact page) in the real browser, and keep the
    rendered page when it shows what was missing. Returns pages replaced."""
    by_domain: dict[str, list] = {}
    for r in conn.execute(
        "SELECT root_domain, phone, street, zip5, secondary_values FROM prep_source_records "
        "WHERE run_id=%s AND root_domain IS NOT NULL AND root_domain <> ''",
        (run_id,),
    ).fetchall():
        by_domain.setdefault(r["root_domain"], []).append(r)

    replaced = 0
    for domain, recs in by_domain.items():
        pages = conn.execute(
            "SELECT url, page_type, content, rendered FROM prep_web_pages WHERE root_domain=%s", (domain,)
        ).fetchall()
        text = crawl.extract_text(" ".join((p["content"] or "") for p in pages))
        missing = [r for r in recs if not _on_site(text, r)]
        if not pages or not missing:
            continue
        for p in crawl.pages_to_render(pages):
            fr = renderer.fetch(p["url"])
            # fr.rendered: the offline stub isn't a browser, its page is made up.
            if not (fr.ok and fr.rendered) or crawl.is_block_page(fr.status_code, fr.text):
                continue
            content = crawl.strip_nul(fr.text)
            shown = crawl.extract_text(content)
            if not any(_on_site(shown, r) for r in missing):
                continue
            conn.execute(
                "UPDATE prep_web_pages SET content=%s, content_hash=%s, rendered=true, fetched_at=now() WHERE url=%s",
                (content, hashlib.sha1(content.encode("utf-8", "ignore")).hexdigest(), p["url"]),
            )
            replaced += 1
            break
    return replaced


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
    blocked_domains: set[str] = set()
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
        blocked, _ = _crawl_domain(conn, domain, home_url, keyword_map, fetcher, renderer)
        if blocked:
            blocked_domains.add(domain)
        crawled += 1
    rendered = _render_unproven(conn, run_id, renderer)

    statused = 0
    with conn.transaction():
        # Idempotent re-run: clear this run's prior site-blocked review items.
        conn.execute(
            "DELETE FROM prep_review_items WHERE run_id=%s AND queue='M4' AND payload->>'kind'='site_blocked'",
            (run_id,),
        )
        for r in conn.execute(
            "SELECT id, distributor_id, name, root_domain, phone, street, zip5, secondary_values "
            "FROM prep_source_records WHERE run_id=%s",
            (run_id,),
        ).fetchall():
            rd = r["root_domain"]
            # Anti-bot block: can't read the site. Keep Google values, mark blocked,
            # and flag for a human to glance at it in a normal browser.
            if rd and rd in blocked_domains:
                conn.execute(
                    "UPDATE prep_source_records SET website_status='blocked', contact_source='google' WHERE id=%s",
                    (r["id"],),
                )
                conn.execute(
                    "INSERT INTO prep_review_items (run_id, distributor_id, queue, payload) VALUES (%s,%s,'M4',%s)",
                    (run_id, r["distributor_id"], json.dumps({
                        "kind": "site_blocked", "source_record_id": str(r["id"]),
                        "record_name": r["name"], "root_domain": rd,
                        "reason": "site_blocked_antibot",
                    })),
                )
                statused += 1
                continue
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
            text = crawl.extract_text(" ".join((p["content"] or "") for p in pages))
            name_ok = _provisional_name_match(r["name"] or "", text)
            signal = _on_site(text, r)
            conn.execute(
                "UPDATE prep_source_records SET website_status=%s WHERE id=%s",
                (crawl.website_status(True, name_ok, signal), r["id"]),
            )
            statused += 1

    log.info("website_crawl run=%s domains_crawled=%s rendered=%s statused=%s", run_id, crawled, rendered, statused)
    return statused


_NAME_CHECK_SYSTEM = "You verify whether a website belongs to a specific business. Answer only with JSON."


def _load_abbrev(conn: psycopg.Connection, settings_version_id: Any) -> dict[str, str]:
    m: dict[str, str] = {}
    if settings_version_id is not None:
        for row in conn.execute(
            "SELECT word, expansion FROM prep_name_words WHERE settings_version_id=%s", (settings_version_id,)
        ).fetchall():
            w = (row["word"] or "").strip().lower()
            e = (row["expansion"] or "").strip().lower()
            if w and e:
                m[w] = e.split()[0]  # first word of the expansion is the standard token
    return m


def _name_check_prompt(name: str, site_names: list[str], page_text: str) -> str:
    return (
        f"Company: {name}.\n"
        f"Names found on the website: {', '.join(site_names) or '(none)'}\n"
        f"Website text (truncated):\n{page_text[:4000]}\n\n"
        'Return ONLY JSON: {"same_business":"yes|no|unsure","relationship":'
        '"same_business|parent_company|division|different_business",'
        '"name":"the name the business uses","evidence":"<=25 words from the site","evidence_url":""}'
    )


def _parse_json(text: str) -> Optional[dict]:
    try:
        return json.loads(text)
    except Exception:
        m = re.search(r"\{.*\}", text or "", re.S)
        if m:
            try:
                return json.loads(m.group(0))
            except Exception:
                return None
    return None


@register("name_check")
def name_check(conn: psycopg.Connection, job: dict[str, Any]) -> int:
    """SH-7: compare each record's name to the names on its (cached) website and
    act on the band. pass → website_status verified/name_only; fail → rejected;
    0.60–0.89 (or a distinctive match without a site signal) → one AI call per
    domain (cached), mapped yes→pass / no→fail / parent·division·unsure→M4 review.
    A match with no phone/address on the site always goes to review. Recomputes
    website_status, replacing the crawl's provisional value. Returns records
    assessed."""
    payload = job.get("payload") or {}
    run_id = payload.get("run_id") or job.get("run_id")
    run = conn.execute("SELECT settings_version_id FROM prep_runs WHERE id=%s", (run_id,)).fetchone()
    sv = run["settings_version_id"] if run else None
    abbrev = _load_abbrev(conn, sv)
    generic = namecheck.DEFAULT_GENERIC_WORDS
    ai = get_ai()
    ai_cache: dict[tuple, Optional[dict]] = {}  # per domain + name

    rows = conn.execute(
        "SELECT id, distributor_id, label, name, city, root_domain, phone, street, zip5, name_truncated, "
        "secondary_values FROM prep_source_records "
        "WHERE run_id=%s AND root_domain IS NOT NULL AND root_domain <> ''",
        (run_id,),
    ).fetchall()

    assessed = 0
    with conn.transaction():
        for r in rows:
            rd = r["root_domain"]
            pages = conn.execute("SELECT content FROM prep_web_pages WHERE root_domain=%s", (rd,)).fetchall()
            if not pages:
                continue  # no crawl — website_crawl already set 'none'
            html = " ".join((p["content"] or "") for p in pages)
            site_names = namecheck.extract_site_names(html)
            text = crawl.extract_text(html)
            signal = _on_site(text, r)
            score, dmatch, _matched = namecheck.best_name_match(r["name"] or "", site_names, abbrev, generic)
            band = namecheck.name_band(score, dmatch, signal)
            backed = signal
            if r["label"] == "local_search" and band == "fail" and signal:
                band = "ai"  # its phone or address is on the site: ask before rejecting
            if r["label"] == "vio":
                # Name first: compare what identifies the company, not trade words.
                # The website comes from its Google listing, so an accepted listing
                # and the same name on the site back each other up.
                verdicts = [listing.best_name(_known_names(r), sn, (r["city"],), bool(r["name_truncated"]))
                            for sn in site_names]
                same, close = listing.SAME in verdicts, listing.CLOSE in verdicts
                dmatch = same or close
                score = 1.0 if same else (0.8 if close else min(score, 0.5))
                backed = signal or (same and _vio_match(r).get("decision") == listing.ACCEPT)
                band = "pass" if same or (close and signal) else ("ai" if close or signal else "fail")

            if band == "pass":
                outcome = "pass"
            elif band == "fail":
                outcome = "fail"
            else:  # ai band — one call per domain, cached; stub → unsure → review
                if (rd, r["name"]) not in ai_cache:
                    ai_res = ai.complete(
                        AiRequest(
                            purpose="name_check",
                            prompt=_name_check_prompt(r["name"] or "", site_names, text),
                            system=_NAME_CHECK_SYSTEM,
                            max_tokens=400,
                        )
                    )
                    ai_cache[(rd, r["name"])] = _parse_json(ai_res.text)
                    conn.execute(
                        "INSERT INTO prep_ai_calls (run_id, purpose, model, tokens, result) VALUES (%s,%s,%s,%s,%s)",
                        (
                            run_id,
                            "name_check",
                            ai_res.model,
                            (ai_res.input_tokens + ai_res.output_tokens),
                            json.dumps({"domain": rd, "parsed": ai_cache[(rd, r["name"])]}),
                        ),
                    )
                res = ai_cache[(rd, r["name"])] or {}
                same, rel = res.get("same_business"), res.get("relationship")
                if same == "yes" and rel in ("same_business", None):
                    outcome = "pass"
                elif same == "no":
                    outcome = "fail"
                else:
                    outcome = "review"

            # A name match with nothing else behind it always goes to review.
            if outcome == "pass" and not backed:
                outcome = "review"

            if outcome == "pass":
                status = "verified"
            elif outcome == "fail":
                status = "rejected"
            else:  # review
                status = "name_only" if (dmatch or score >= 0.6) else "rejected"

            conn.execute(
                "UPDATE prep_source_records SET website_status=%s WHERE id=%s", (status, r["id"])
            )
            if outcome == "review":
                conn.execute(
                    "INSERT INTO prep_review_items (run_id, distributor_id, queue, payload) VALUES (%s,%s,'M4',%s)",
                    (
                        run_id,
                        r["distributor_id"],
                        json.dumps(
                            {
                                "source_record_id": str(r["id"]),
                                "record_name": r["name"],
                                "site_names": site_names,
                                "score": round(score, 3),
                                "has_signal": signal,
                                "reason": "name_check",
                            }
                        ),
                    ),
                )
            if r["label"] == "local_search":
                # Kept for local_search_names and flag_site_mismatch.
                parsed = ai_cache.get((rd, r["name"])) if band == "ai" else None
                site_check = {
                    "outcome": outcome, "has_signal": signal,
                    "google_name": ((r["secondary_values"] or {}).get("site_check") or {}).get("google_name") or r["name"],
                    "site_name": listing.public_name(str((parsed or {}).get("name") or "")) or None,
                    "site_names": site_names[:5],
                }
                conn.execute(
                    "UPDATE prep_source_records SET secondary_values=COALESCE(secondary_values,'{}'::jsonb) || %s::jsonb "
                    "WHERE id=%s",
                    (json.dumps({"site_check": site_check}), r["id"]),
                )
            assessed += 1

    log.info("name_check run=%s assessed=%s", run_id, assessed)
    return assessed


_PASS_A_SYSTEM = ("You extract the business's own people (owners, staff, team, leadership, contacts) "
                  "from its website. NEVER include customers, clients, reviewers, or testimonial/review "
                  "authors — people quoted praising the business are not contacts. Answer only with JSON.")
_PASS_B_SYSTEM = ("You extract a commercial business's own people from its website and judge current vs "
                  "historical. NEVER include customers, reviewers, or testimonial authors. Answer only with JSON.")


def _pass_a_prompt(name: str, text: str, emails: Optional[list[str]] = None) -> str:
    email_line = ""
    if emails:
        email_line = (
            "Emails found on the site (from mailto: links and text): " + ", ".join(emails[:30]) + ". "
            "Assign one to a person only when the local-part or nearby context clearly identifies them; "
            "a generic inbox (info@, office@, sales@, contact@) belongs to no single person. "
            "Do not invent emails.\n"
        )
    return (
        f"Company: {name}.\n{email_line}Website text (truncated):\n{text[:6000]}\n\n"
        'Return ONLY JSON {"people":[{"first_name":"","last_name":"","title_as_written":"",'
        '"role_category":"owner|executive|fleet_or_operations|purchasing|office|sales|technician|customer_or_reviewer|other",'
        '"current_status":"current|historical|unclear","email":"","phone":"",'
        '"evidence_quote":"<=25 words","evidence_url":""}],"services":[],"locations":[],"areas_served":[]}. '
        "Only the business's OWN people (owner/staff/team/leadership/contacts). Do NOT list customers, "
        "clients, reviewers, or anyone named in a testimonial or review; if a name appears only in a "
        'review/testimonial, omit it (or tag role_category "customer_or_reviewer"). '
        "Never invent a person who is not named. Return [] for people if none are named."
    )


def _pass_b_prompt(name: str, city: str, state: str, run_date: str, text: str) -> str:
    return (
        "You are extracting people from a commercial business's website text.\n"
        f"Company: {name} ({city}, {state}). Today's date: {run_date}.\n"
        f"Pages:\n{text[:6000]}\n\n"
        'For every named person, return JSON {"people":[{"first_name":"","last_name":"",'
        '"title_as_written":"","role_category":"owner|executive|fleet_or_operations|purchasing|'
        'office|sales|technician|other","current_status":"current|historical|unclear",'
        '"evidence_quote":"<=25 words","evidence_url":""}]}.\n'
        'Rules: "historical" = past tense, a founder of an earlier era, retired, deceased, or '
        'having handed the business on. "current" = on a team/staff/contact page, or a present-tense '
        "title with no historical signal. A founder can also be current. If the only mention is in a "
        'company-history paragraph, use "unclear". Do NOT list customers, clients, reviewers, or people '
        "named in testimonials/reviews — they are not the business's people. "
        "Never infer a person who isn't named. Return [] if none."
    )


@register("extract_contacts")
def extract_contacts(conn: psycopg.Connection, job: dict[str, Any]) -> int:
    """SH-9: from believable websites (verified/name_only), AI Pass A extracts
    people, Pass B (stronger model) makes the founder-vs-current-operator call.
    Apply the copyright-age downgrade, dedup (email then name), store per source
    record with suggested-decision-maker flags. One AI pass per domain, cached.
    Returns people stored."""
    payload = job.get("payload") or {}
    run_id = payload.get("run_id") or job.get("run_id")
    run_date = datetime.now(timezone.utc)
    run_year = run_date.year
    ai = get_ai()

    rows = conn.execute(
        "SELECT id, name, city, state, root_domain FROM prep_source_records "
        "WHERE run_id=%s AND website_status IN ('verified','name_only') "
        "AND root_domain IS NOT NULL AND root_domain <> ''",
        (run_id,),
    ).fetchall()

    domain_people: dict[str, list[dict]] = {}
    stored = 0
    decision_makers = 0
    with conn.transaction():
        for r in rows:
            rd = r["root_domain"]
            pages = conn.execute("SELECT content FROM prep_web_pages WHERE root_domain=%s", (rd,)).fetchall()
            if not pages:
                continue
            raw_html = " ".join((p["content"] or "") for p in pages)
            text = crawl.extract_text(raw_html)
            # mailto from the HTML + plain-@ from the visible text (skips script/JSON noise)
            emails = crawl.extract_emails(raw_html, text)

            if rd not in domain_people:
                a = ai.complete(
                    AiRequest(purpose="contacts_pass_a", prompt=_pass_a_prompt(r["name"] or "", text, emails),
                              system=_PASS_A_SYSTEM, max_tokens=1500)
                )
                conn.execute(
                    "INSERT INTO prep_ai_calls (run_id, purpose, model, tokens, result) VALUES (%s,'contacts_pass_a',%s,%s,%s)",
                    (run_id, a.model, a.input_tokens + a.output_tokens, json.dumps({"domain": rd})),
                )
                people = (_parse_json(a.text) or {}).get("people") or []
                if people:  # Pass B only when Pass A found someone
                    b = ai.complete(
                        AiRequest(
                            purpose="contacts_pass_b", model=STRONG_AI_MODEL,
                            prompt=_pass_b_prompt(r["name"] or "", r["city"] or "", r["state"] or "", run_date.date().isoformat(), text),
                            system=_PASS_B_SYSTEM, max_tokens=1500,
                        )
                    )
                    conn.execute(
                        "INSERT INTO prep_ai_calls (run_id, purpose, model, tokens, result) VALUES (%s,'contacts_pass_b',%s,%s,%s)",
                        (run_id, b.model, b.input_tokens + b.output_tokens, json.dumps({"domain": rd})),
                    )
                    people_b = (_parse_json(b.text) or {}).get("people")
                    if people_b:
                        people = people_b
                people = contacts.drop_reviewer_names(people)  # SH-9: no testimonial/review authors
                people = contacts.assign_emails(people, emails, rd)  # recover emails; prefer the site's own domain
                newest = contacts.newest_copyright_year(text)
                people = contacts.apply_copyright_downgrade(people, newest, run_year)
                domain_people[rd] = contacts.merge_people(people)

            # idempotent re-run: replace this record's website-sourced contacts
            conn.execute("DELETE FROM prep_contacts WHERE source_record_id=%s AND source='website'", (r["id"],))
            for p in domain_people[rd]:
                role, status = p.get("role_category"), p.get("current_status")
                dm = contacts.is_suggested_decision_maker(role, status)
                conn.execute(
                    "INSERT INTO prep_contacts (source_record_id, first_name, last_name, title, email, phone, "
                    "role_category, current_status, source, is_suggested_decision_maker, evidence_url) "
                    "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,'website',%s,%s)",
                    (
                        r["id"], p.get("first_name"), p.get("last_name"),
                        p.get("title_as_written") or p.get("title"),
                        (p.get("email") or None), (p.get("phone") or None),
                        role, status, dm, p.get("evidence_url"),
                    ),
                )
                stored += 1
                if dm:
                    decision_makers += 1

    log.info("extract_contacts run=%s people=%s decision_makers=%s", run_id, stored, decision_makers)
    return stored


_COMPANY_FIELDS = ("name", "street", "unit", "city", "state", "zip5", "phone", "website",
                   "root_domain", "place_id", "lat", "lng", "industry", "status", "owner_id",
                   "source_program_id", "total_vehicles", "truck_count", "van_count", "fleet_text",
                   "owner_email", "program_code")


def _load_shared_identifiers(conn: psycopg.Connection, distributor_id: Any) -> tuple[set, set]:
    domains, phones = set(), set()
    for row in conn.execute(
        "SELECT kind, value FROM prep_shared_identifiers WHERE distributor_id=%s OR distributor_id IS NULL",
        (distributor_id,),
    ).fetchall():
        (domains if row["kind"] == "domain" else phones).add((row["value"] or "").strip().lower())
    return domains, phones


def _pick_primary(members: list[dict]) -> dict:
    def rank(m):
        r = m["_row"]
        # A VIO listing still in question ranks below an accepted one.
        place = 0 if not r["place_id"] else (2 if _vio_match(r).get("decision", listing.ACCEPT) == listing.ACCEPT else 1)
        return (place, 1 if r["website_status"] == "verified" else 0, r["review_count"] or 0)
    return max(members, key=rank)


def _distinct_contact_count(conn: psycopg.Connection, source_record_ids: list) -> int:
    if not source_record_ids:
        return 0
    rows = conn.execute(
        "SELECT first_name, last_name, email FROM prep_contacts WHERE source_record_id = ANY(%s)",
        (source_record_ids,),
    ).fetchall()
    return len(contacts.merge_people([dict(r) for r in rows]))


def _website_fresh_mobile(conn: psycopg.Connection, root_domain: Optional[str], run_year: int) -> bool:
    if not root_domain:
        return False
    pages = conn.execute("SELECT content FROM prep_web_pages WHERE root_domain=%s", (root_domain,)).fetchall()
    if not pages:
        return False
    html = " ".join((p["content"] or "") for p in pages)
    newest = contacts.newest_copyright_year(crawl.extract_text(html))
    mobile = "viewport" in html.lower()
    return bool(newest and newest >= run_year - 1 and mobile)


def _dedup_company_contacts(conn: psycopg.Connection, company_id: Any) -> None:
    """Collapse duplicate people on a merged company (email, then first+last).
    Source-data people beat website people (SH-9), then a suggested
    decision-maker beats a non-suggested twin. The kept row takes the twin's
    values only for its own empty fields (title, email, phone, role, status,
    evidence), and the decision-maker flag if the twin had it."""
    rows = conn.execute(
        "SELECT id, first_name, last_name, email, is_suggested_decision_maker "
        "FROM prep_contacts WHERE company_id=%s "
        "ORDER BY (source='source') DESC, is_suggested_decision_maker DESC, id",
        (company_id,),
    ).fetchall()
    seen: dict = {}
    for r in rows:
        email = (r["email"] or "").strip().lower()
        key = ("e", email) if email else ("n", (r["first_name"] or "").lower(), (r["last_name"] or "").lower())
        if key in seen:
            conn.execute(
                "UPDATE prep_contacts k SET title=COALESCE(k.title, t.title), email=COALESCE(k.email, t.email), "
                "phone=COALESCE(k.phone, t.phone), role_category=COALESCE(k.role_category, t.role_category), "
                "current_status=COALESCE(k.current_status, t.current_status), "
                "evidence_url=COALESCE(k.evidence_url, t.evidence_url), "
                "is_suggested_decision_maker=(k.is_suggested_decision_maker OR t.is_suggested_decision_maker) "
                "FROM prep_contacts t WHERE k.id=%s AND t.id=%s",
                (seen[key], r["id"]),
            )
            conn.execute("DELETE FROM prep_contacts WHERE id=%s", (r["id"],))
        else:
            seen[key] = r["id"]


@register("site_contact")
def site_contact(conn: psycopg.Connection, job: dict[str, Any]) -> int:
    """Website-as-source-of-truth for address + phone. For believable sites
    (verified/name_only), ask AI to pick the site location that corresponds to
    the Google listing, then overwrite the record's address/phone with it
    (field-by-field), keeping the original Google values as a guide in
    google_contact. Flags M4 review per the operator rules (nearest-no-match
    always; a confident match only when the city differs). Returns records whose
    address/phone were taken from the website."""
    payload = job.get("payload") or {}
    run_id = payload.get("run_id") or job.get("run_id")
    ai = get_ai()
    anchor_fields = ("street", "unit", "city", "state", "zip5", "phone")

    rows = conn.execute(
        "SELECT id, distributor_id, name, street, unit, city, state, zip5, phone, "
        "root_domain, google_contact, label, secondary_values "
        "FROM prep_source_records WHERE run_id=%s "
        "AND website_status IN ('verified','name_only') "
        "AND root_domain IS NOT NULL AND root_domain <> ''",
        (run_id,),
    ).fetchall()

    run_states = _run_target_states(conn, run_id)
    from_site = 0
    with conn.transaction():
        # Idempotent re-run: drop this run's prior site-location review items.
        conn.execute(
            "DELETE FROM prep_review_items WHERE run_id=%s AND queue='M4' "
            "AND payload->>'kind'='site_location'",
            (run_id,),
        )
        for r in rows:
            pages = conn.execute(
                "SELECT content FROM prep_web_pages WHERE root_domain=%s", (r["root_domain"],)
            ).fetchall()
            if not pages:
                continue
            text = crawl.extract_text(" ".join((p["content"] or "") for p in pages))

            # Anchor on the ORIGINAL Google values. On a re-run restore them from
            # the stash so we never anchor on a previous website override.
            gc = r["google_contact"] or {f: r[f] for f in anchor_fields}
            anchor = {**{f: gc.get(f) for f in anchor_fields}, "name": r["name"]}

            res = ai.complete(
                AiRequest(
                    purpose="site_location",
                    system=sitecontact.SITE_LOCATION_SYSTEM,
                    prompt=sitecontact.site_location_prompt(anchor, text),
                    max_tokens=600,
                )
            )
            conn.execute(
                "INSERT INTO prep_ai_calls (run_id, purpose, model, tokens, result) VALUES (%s,'site_location',%s,%s,%s)",
                (run_id, res.model, res.input_tokens + res.output_tokens, json.dumps({"domain": r["root_domain"]})),
            )
            decision = sitecontact.decide_site_contact(anchor, _parse_json(res.text))
            # Never trade an in-state Google listing for an out-of-state site address.
            decision = sitecontact.keep_in_region(decision, anchor, region.allowed_states(run_states, gc.get("state")))
            chosen = decision["chosen"]
            # Site phones come as typed ("(713) 672-7 545"); store them like every other.
            chosen["phone"] = cleanup.normalize_phone(chosen["phone"]) or cleanup.normalize_phone(gc.get("phone")) or ""
            m = _vio_match(r)
            from_vio = r["label"] == "vio" and not (m.get("fill") and (m.get("listing") or {}).get("street"))
            source = "vio" if from_vio and decision["source"] == sitecontact.SRC_GOOGLE else decision["source"]

            # Changing the address invalidates any prior USPS check; address_check
            # (next stage) recomputes it on the chosen address.
            conn.execute(
                "UPDATE prep_source_records SET street=%s, unit=%s, city=%s, state=%s, zip5=%s, phone=%s, "
                "contact_source=%s, google_contact=%s, address_status=NULL WHERE id=%s",
                (
                    chosen["street"] or None, chosen["unit"] or None, chosen["city"] or None,
                    chosen["state"] or None, chosen["zip5"] or None, chosen["phone"] or None,
                    source, json.dumps({f: gc.get(f) for f in anchor_fields}), r["id"],
                ),
            )
            if decision["source"] in (sitecontact.SRC_WEBSITE, sitecontact.SRC_WEBSITE_NEAREST):
                from_site += 1
            if decision["flag"]:
                conn.execute(
                    "INSERT INTO prep_review_items (run_id, distributor_id, queue, payload) VALUES (%s,%s,'M4',%s)",
                    (
                        run_id, r["distributor_id"],
                        json.dumps({
                            "kind": "site_location",
                            "source_record_id": str(r["id"]),
                            "record_name": r["name"],
                            "reason": decision["reason"],
                            "compared_with": "vio" if from_vio else "google",
                            "google": {k: gc.get(k) for k in ("street", "city", "state", "zip5", "phone")},
                            "chosen": {k: chosen.get(k) for k in ("street", "city", "state", "zip5", "phone")},
                        }),
                    ),
                )
    log.info("site_contact run=%s from_site=%s", run_id, from_site)
    return from_site


_SITE_PROFILE_SYSTEM = "You read a business's website and say what it is called and what it does. Answer only with JSON."


def _site_profile_prompt(names: list[Optional[str]], site_names: list[str], text: str, industries: list[str]) -> str:
    return (
        f"We know this business as: {'; '.join(n for n in names if n)}.\n"
        f"Names found on the website: {', '.join(site_names[:15]) or '(none)'}\n"
        f"Website text (truncated):\n{text[:8000]}\n\n"
        "Industries (use these labels exactly): " + "; ".join(industries) + "\n\n"
        'Return ONLY JSON: {"name":"the public name the business uses for itself, without LLC/Inc","primary":"the one '
        'industry label for its main work","also":["other labels for work it clearly offers customers"]}. '
        "Judge by the work described, not by the business name. Making sheet metal, ductwork or HVAC parts is not "
        'Roofing. If the text doesn\'t show what the business does, use "" for primary.'
    )


def _site_profile(conn, run_id: Any, ai, cache: dict[str, dict], domain: str, names: list, industries) -> dict:
    """What a website says its business is called and does; one AI call per domain."""
    if domain not in cache:
        html = " ".join(
            (p["content"] or "")
            for p in conn.execute("SELECT content FROM prep_web_pages WHERE root_domain=%s", (domain,)).fetchall()
        )
        res = ai.complete(AiRequest(
            purpose="site_profile", system=_SITE_PROFILE_SYSTEM, max_tokens=300,
            prompt=_site_profile_prompt(
                names, namecheck.extract_site_names(html), crawl.extract_text(html), sorted(industries)
            ),
        ))
        parsed = _parse_json(res.text)
        cache[domain] = parsed if isinstance(parsed, dict) else {}
        conn.execute(
            "INSERT INTO prep_ai_calls (run_id, purpose, model, tokens, result) VALUES (%s,'site_profile',%s,%s,%s)",
            (run_id, res.model, res.input_tokens + res.output_tokens,
             json.dumps({"domain": domain, "parsed": cache[domain]})),
        )
    return cache[domain]


@register("local_search_names")
def local_search_names(conn: psycopg.Connection, job: dict[str, Any]) -> int:
    """The name from the company's own matching website instead of its Google
    listing's, by the same rule as vio_profile: a website name that isn't clearly
    the same company is never used, it goes to review (flag_site_mismatch). Google's
    name stays in secondary_values.
    Returns records renamed."""
    payload = job.get("payload") or {}
    run_id = payload.get("run_id") or job.get("run_id")
    run = conn.execute("SELECT settings_version_id FROM prep_runs WHERE id=%s", (run_id,)).fetchone()
    _free, industries, _sic = _load_reference(conn, run["settings_version_id"] if run else None)
    ai = get_ai()
    profiles: dict[str, dict] = {}
    renamed = 0
    rows = conn.execute(
        "SELECT id, name, city, root_domain, secondary_values FROM prep_source_records "
        "WHERE run_id=%s AND label='local_search' AND website_status IN ('verified','name_only') "
        "AND root_domain IS NOT NULL AND root_domain <> ''",
        (run_id,),
    ).fetchall()
    with conn.transaction():
        for r in rows:
            google = ((r["secondary_values"] or {}).get("site_check") or {}).get("google_name") or r["name"]
            profile = _site_profile(conn, run_id, ai, profiles, r["root_domain"], [google], industries)
            name = listing.website_name([google], profile.get("name"), (r["city"],))
            if name and name != r["name"]:
                conn.execute("UPDATE prep_source_records SET name=%s WHERE id=%s", (name, r["id"]))
                renamed += 1
            elif not name and profile.get("name"):
                # The site is theirs, but under another name: a person picks.
                sc = {**((r["secondary_values"] or {}).get("site_check") or {}), "outcome": "name_differs",
                      "google_name": google, "site_name": listing.public_name(str(profile["name"]))}
                conn.execute(
                    "UPDATE prep_source_records SET secondary_values=COALESCE(secondary_values,'{}'::jsonb) || %s::jsonb "
                    "WHERE id=%s",
                    (json.dumps({"site_check": sc}), r["id"]),
                )
    log.info("local_search_names run=%s renamed=%s of %s", run_id, renamed, len(rows))
    return renamed


@register("flag_site_mismatch")
def flag_site_mismatch(conn: psycopg.Connection, job: dict[str, Any]) -> int:
    """Local search: a company whose website belongs to a different name isn't
    confirmed. Open an M4 item showing both names (VIO does this in
    flag_unconfirmed). Idempotent per run. Returns items opened."""
    payload = job.get("payload") or {}
    run_id = payload.get("run_id") or job.get("run_id")
    by_company: dict[Any, list] = {}
    for r in conn.execute(
        "SELECT c.id AS company_id, c.distributor_id, c.name, s.id AS source_id, s.root_domain, s.website_status, "
        "s.secondary_values FROM prep_companies c JOIN prep_company_links l ON l.company_id = c.id "
        "JOIN prep_source_records s ON s.id = l.source_record_id AND s.website = c.website "
        "WHERE c.run_id=%s AND s.label='local_search' AND NOT c.excluded_from_cohort ORDER BY s.created_at, s.id",
        (run_id,),
    ).fetchall():
        by_company.setdefault(r["company_id"], []).append(r)
    opened = 0
    with conn.transaction():
        conn.execute(
            "DELETE FROM prep_review_items WHERE run_id=%s AND queue='M4' AND payload->>'kind'='website'", (run_id,)
        )
        for company_id, members in by_company.items():
            q = listing.site_mismatch(members)
            if q is None:
                continue
            conn.execute(
                "INSERT INTO prep_review_items (run_id, distributor_id, queue, company_ids, payload, status) "
                "VALUES (%s,%s,'M4',%s,%s,'open')",
                (run_id, members[0]["distributor_id"], json.dumps([str(company_id)]),
                 json.dumps({**q, "record_name": members[0]["name"]})),
            )
            opened += 1
    log.info("flag_site_mismatch run=%s items=%s", run_id, opened)
    return opened


@register("vio_profile")
def vio_profile(conn: psycopg.Connection, job: dict[str, Any]) -> int:
    """Name and industry for VIO records, best source first: the company's own
    matching website, then its Google listing, then the registration. The SIC on
    a registration is often wrong, so an industry the run didn't ask for is kept
    for review (flag_unconfirmed), not dropped. Returns records settled."""
    payload = job.get("payload") or {}
    run_id = payload.get("run_id") or job.get("run_id")
    run = conn.execute(
        "SELECT settings_version_id, selected_industries FROM prep_runs WHERE id=%s", (run_id,)
    ).fetchone()
    _free, industries, _sic = _load_reference(conn, run["settings_version_id"] if run else None)
    selected = set((run["selected_industries"] if run else None) or [])
    ai = get_ai()
    profiles: dict[str, dict] = {}  # one AI call per domain

    rows = conn.execute(
        "SELECT id, name, city, industry, root_domain, website_status, name_truncated, secondary_values "
        "FROM prep_source_records WHERE run_id=%s AND label='vio'",
        (run_id,),
    ).fetchall()
    with conn.transaction():
        for r in rows:
            names = _known_names(r)
            rd = r["root_domain"]
            profile: dict = {}
            if rd and r["website_status"] in ("verified", "name_only"):
                profile = _site_profile(conn, run_id, ai, profiles, rd, names, industries)
            site_name = listing.website_name(names, profile.get("name"), (r["city"],), bool(r["name_truncated"]))
            m = _vio_match(r)
            google = listing.type_industries((m.get("listing") or {}).get("types") or []) if m.get("fill") else []
            ind = listing.settle_industry(
                _vio_values(r).get("industry") or r["industry"], profile, google, selected, industries,
                [*names, site_name],
            )
            sv = {**(r["secondary_values"] or {}), "profile": profile, "industry": ind}
            conn.execute(
                "UPDATE prep_source_records SET name=%s, industry=%s, secondary_values=%s WHERE id=%s",
                (site_name or names[1] or names[0], ind["value"] or r["industry"], json.dumps(sv), r["id"]),
            )
    log.info("vio_profile run=%s records=%s sites=%s", run_id, len(rows), len(profiles))
    return len(rows)


@register("vio_contact_phone")
def vio_contact_phone(conn: psycopg.Connection, job: dict[str, Any]) -> int:
    """A registration's phone that isn't the company's main number is probably the
    contact's cell or direct line, so keep it on the contact. Returns contacts updated."""
    payload = job.get("payload") or {}
    run_id = payload.get("run_id") or job.get("run_id")
    return conn.execute(
        "UPDATE prep_contacts k SET phone = s.secondary_values->'vio'->>'phone' FROM prep_source_records s "
        "WHERE s.id = k.source_record_id AND s.run_id=%s AND s.label='vio' AND k.source='source' "
        "AND COALESCE(k.phone, '') = '' AND COALESCE(s.secondary_values->'vio'->>'phone', '') <> '' "
        "AND s.secondary_values->'vio'->>'phone' IS DISTINCT FROM s.phone",
        (run_id,),
    ).rowcount


def _has_identity(row: dict[str, Any]) -> bool:
    """A matching website, or a Google listing we accept as this company's (a VIO
    listing still in question doesn't count)."""
    if row["website_status"] == "verified":
        return True
    return bool(row["place_id"]) and _vio_match(row).get("decision", listing.ACCEPT) == listing.ACCEPT


@register("assemble_companies")
def assemble_companies(conn: psycopg.Connection, job: dict[str, Any]) -> int:
    """SH-10 within-source dedupe + SH-11 priority + SH-12 unverified: cluster a
    run's source records with the MG-3 matcher, build one prep_company per cluster,
    link the records, re-home + dedupe contacts, set identity_status (unverified
    when no verified website or Place ID), score priority 1–5, and open an M1
    review item for each review-band pair. Idempotent per run. Returns companies
    built."""
    payload = job.get("payload") or {}
    run_id = payload.get("run_id") or job.get("run_id")
    run = conn.execute("SELECT settings_version_id FROM prep_runs WHERE id=%s", (run_id,)).fetchone()
    sv = run["settings_version_id"] if run else None
    run_year = datetime.now(timezone.utc).year
    abbrev = _load_abbrev(conn, sv)
    generic = namecheck.DEFAULT_GENERIC_WORDS

    rows = conn.execute(
        "SELECT * FROM prep_source_records WHERE run_id=%s ORDER BY created_at, id", (run_id,)
    ).fetchall()
    if not rows:
        return 0
    distributor_id = rows[0]["distributor_id"]
    shared_domains, shared_phones = _load_shared_identifiers(conn, distributor_id)

    recs: list[dict] = []
    for r in rows:
        recs.append({
            "name": r["name"], "root_domain": r["root_domain"], "website_status": r["website_status"],
            "place_id": r["place_id"], "phone": r["phone"], "street": r["street"], "zip5": r["zip5"],
            "unit": r["unit"], "multi_unit": r["multi_unit"], "lat": r["lat"], "lng": r["lng"],
            "confirmed": r["address_status"] == "valid",
            "shared_domain": (r["root_domain"] or "").strip().lower() in shared_domains,
            "shared_phone": (r["phone"] or "").strip().lower() in shared_phones,
            "_row": r,
        })

    clusters, review_pairs = matching.cluster_records(recs, abbrev, generic)
    review_idx = {i for pair in review_pairs for i in pair[:2]}
    sr_to_company: dict[int, str] = {}  # recs index → company id (for M1 company_ids)

    made = 0
    with conn.transaction():
        # idempotent reset for this run
        conn.execute(
            "UPDATE prep_contacts SET company_id=NULL WHERE company_id IN (SELECT id FROM prep_companies WHERE run_id=%s)",
            (run_id,),
        )
        conn.execute(
            "DELETE FROM prep_company_links WHERE company_id IN (SELECT id FROM prep_companies WHERE run_id=%s)",
            (run_id,),
        )
        conn.execute(
            "DELETE FROM prep_field_values WHERE company_id IN (SELECT id FROM prep_companies WHERE run_id=%s)",
            (run_id,),
        )
        conn.execute("DELETE FROM prep_companies WHERE run_id=%s", (run_id,))
        conn.execute("DELETE FROM prep_review_items WHERE run_id=%s AND queue='M1'", (run_id,))
        conn.execute(
            "DELETE FROM prep_review_items WHERE run_id=%s AND queue='M3' AND payload->>'kind'='entity_check'",
            (run_id,),
        )

        entity_groups: dict[str, list[str]] = {}
        for cluster in clusters:
            members = [recs[i] for i in cluster]
            primary = _pick_primary(members)
            ordered = [primary] + [m for m in members if m is not primary]

            def pick(field):
                # CP-2: a value the client supplied beats one we filled in, even
                # from a lower-ranked duplicate (client_fields is empty for other
                # tools, so their order is unchanged).
                client_first = sorted(
                    ordered,
                    key=lambda m: field not in ((m["_row"].get("secondary_values") or {}).get("client_fields") or []),
                )
                for m in client_first:
                    v = m["_row"][field]
                    if v not in (None, ""):
                        return v
                return None

            vals = {f: pick(f) for f in _COMPANY_FIELDS}
            # Status ladder: a customer anywhere in the cluster stays a customer.
            vals["status"] = client.best_status(m["_row"]["status"] for m in ordered) or vals["status"]
            has_identity = any(_has_identity(m["_row"]) for m in members)
            identity_status = "confirmed" if has_identity else "unverified"

            sr_ids = [m["_row"]["id"] for m in members]
            team_count = _distinct_contact_count(conn, sr_ids)
            review_max = max((m["_row"]["review_count"] or 0) for m in members)
            commercial = any((m["_row"]["rdi"] or "").lower() == "commercial" for m in members)
            fleet = any((m["_row"]["total_vehicles"] or 0) > 0 for m in members)
            fresh_mobile = _website_fresh_mobile(conn, vals["root_domain"], run_year)
            pscore, psignals, pexpl = priority.priority_signals(
                vio_fleet=fleet, commercial_address=commercial, website_fresh_mobile=fresh_mobile,
                team_count=team_count, services_count=0, areas_count=0, review_count=review_max,
            )

            in_review = any(i in review_idx for i in cluster)
            # VIO entity check (VP-4/M3): hold a company whose record is flagged a
            # person/holding company for review — never removed automatically.
            entity = next((m["_row"]["entity_flag"] for m in members if m["_row"].get("entity_flag")), None)
            held = in_review or bool(entity)
            hold_reason = "match_review" if in_review else ("entity_check" if entity else None)
            pipeline_state = "in_progress" if held else "ready"
            company_id = conn.execute(
                "INSERT INTO prep_companies (run_id, distributor_id, name, address, city, state, zip5, phone, "
                "website, root_domain, place_id, lat, lng, industry, total_vehicles, truck_count, van_count, "
                "fleet_text, status, owner_id, source_program_id, identity_status, priority_score, priority_signals, "
                "priority_explanation, pipeline_state, hold_reason, settings_version_id, owner_email, program_code) "
                "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id",
                (
                    run_id, distributor_id, vals["name"], vals["street"], vals["city"], vals["state"], vals["zip5"],
                    vals["phone"], vals["website"], vals["root_domain"], vals["place_id"], vals["lat"], vals["lng"],
                    vals["industry"], vals["total_vehicles"], vals["truck_count"], vals["van_count"],
                    vals["fleet_text"], vals["status"], vals["owner_id"], vals["source_program_id"], identity_status, pscore,
                    json.dumps(psignals), pexpl,
                    pipeline_state, hold_reason, sv, vals["owner_email"], vals["program_code"],
                ),
            ).fetchone()["id"]
            if entity:
                entity_groups.setdefault(entity, []).append(str(company_id))

            for ci in cluster:
                conn.execute(
                    "INSERT INTO prep_company_links (company_id, source_record_id) VALUES (%s,%s)",
                    (company_id, recs[ci]["_row"]["id"]),
                )
                conn.execute(
                    "UPDATE prep_contacts SET company_id=%s WHERE source_record_id=%s",
                    (company_id, recs[ci]["_row"]["id"]),
                )
                sr_to_company[ci] = str(company_id)
            _dedup_company_contacts(conn, company_id)
            made += 1

        for (i, j, sc) in review_pairs:
            company_ids = sorted({cid for cid in (sr_to_company.get(i), sr_to_company.get(j)) if cid})
            conn.execute(
                "INSERT INTO prep_review_items (run_id, distributor_id, queue, company_ids, payload) "
                "VALUES (%s,%s,'M1',%s,%s)",
                (
                    run_id, distributor_id, json.dumps(company_ids),
                    json.dumps({
                        "source_record_ids": [str(recs[i]["_row"]["id"]), str(recs[j]["_row"]["id"])],
                        "names": [recs[i]["_row"]["name"], recs[j]["_row"]["name"]],
                        "score": sc, "reason": "possible_duplicate",
                    }),
                ),
            )

        # grouped VIO entity-check items (VP-4/M3): one per reason, company_ids set
        # so the review can bulk Keep all / Exclude all. Review-only — held, not removed.
        for reason, cids in entity_groups.items():
            conn.execute(
                "INSERT INTO prep_review_items (run_id, distributor_id, queue, company_ids, payload) "
                "VALUES (%s,%s,'M3',%s,%s)",
                (run_id, distributor_id, json.dumps(cids),
                 json.dumps({"kind": "entity_check", "reason": reason, "count": len(cids)})),
            )

    log.info("assemble_companies run=%s companies=%s review_pairs=%s entity=%s",
             run_id, made, len(review_pairs), {k: len(v) for k, v in entity_groups.items()})
    return made


# Default cell radius (m): small enough to stay under Google's ~60-result cap.
LS_CELL_RADIUS_M = 3000
LS_MAX_ROUNDS = 3

_ADDR_RE = re.compile(r"\b([A-Z]{2})\s+(\d{5})(?:-\d{4})?\b")


def _parse_formatted_address(fa: Optional[str]) -> tuple[str, str, str, str]:
    """"100 Main St, Anytown, OH 44101, USA" → (street, city, state, zip)."""
    parts = [p.strip() for p in (fa or "").split(",") if p.strip()]
    street = parts[0] if parts else ""
    city = parts[1] if len(parts) >= 2 else ""
    state = zip5 = ""
    for p in parts[2:]:
        m = _ADDR_RE.search(p)
        if m:
            state, zip5 = m.group(1), m.group(2)
            break
    return street, city, state, zip5


def _load_ls_keywords(conn: psycopg.Connection, sv: Any, industries: list[str]) -> tuple[dict[str, list[str]], dict[str, str]]:
    """Return (keywords_by_industry, keyword_lower → industry). Falls back to the
    industry name itself when no keywords are seeded for it."""
    by_ind: dict[str, list[str]] = {}
    if sv is not None:
        for r in conn.execute(
            "SELECT industry, keyword FROM prep_industry_keywords WHERE settings_version_id=%s", (sv,)
        ).fetchall():
            by_ind.setdefault(r["industry"], []).append(r["keyword"])
    kw_industry: dict[str, str] = {}
    out: dict[str, list[str]] = {}
    for ind in industries:
        ks = by_ind.get(ind) or [ind]
        out[ind] = ks
        for k in ks:
            kw_industry.setdefault(k.strip().lower(), ind)
    return out, kw_industry


def _round_keywords(by_ind: dict[str, list[str]], industries: list[str], round_no: int) -> list[str]:
    """Round 1 = each industry's first keyword; later rounds = the next alternate
    keyword per industry (coverage check). Empty when no alternates remain."""
    idx = round_no - 1
    kws: list[str] = []
    seen: set[str] = set()
    for ind in industries:
        ks = by_ind.get(ind) or [ind]
        if idx < len(ks):
            k = ks[idx]
            if k.strip().lower() not in seen:
                seen.add(k.strip().lower())
                kws.append(k)
    return kws


@register("local_search_discovery")
def local_search_discovery(conn: psycopg.Connection, job: dict[str, Any]) -> int:
    """LS-1…LS-5: build the keyword × area-cell search list, run Google discovery
    deduped by Place ID, hold back permanently-closed and excluded-type places,
    log every search, and run the coverage check (up to 3 rounds, stop when a
    round finds nothing new). Every kept record is a prospect with no owner,
    no source_program_id, and blank fleet fields. Returns records created."""
    payload = job.get("payload") or {}
    run_id = payload.get("run_id") or job.get("run_id")
    run = conn.execute(
        "SELECT distributor_id, settings_version_id, selected_industries, center_city, center_lat, center_lng, radius_meters "
        "FROM prep_runs WHERE id=%s",
        (run_id,),
    ).fetchone()
    if not run or run["radius_meters"] is None:
        log.warning("local_search_discovery run=%s missing territory", run_id)
        return 0
    places = get_places()
    center_lat, center_lng = run["center_lat"], run["center_lng"]
    # LS-1: geocode the operator's city name to a center when lat/lng weren't set.
    if center_lat is None or center_lng is None:
        city = (run["center_city"] or "").strip()
        if not city:
            log.warning("local_search_discovery run=%s has no center city or coordinates", run_id)
            return 0
        geo = places.search_text(city)
        if not geo or geo[0].lat is None or geo[0].lng is None:
            raise ValueError(f"could not geocode territory center {city!r}")
        center_lat, center_lng = geo[0].lat, geo[0].lng
        conn.execute(
            "UPDATE prep_runs SET center_lat=%s, center_lng=%s, updated_at=now() WHERE id=%s",
            (center_lat, center_lng, run_id),
        )
        log.info("local_search_discovery run=%s geocoded %r -> (%.5f, %.5f)", run_id, city, center_lat, center_lng)
    distributor_id = run["distributor_id"]
    sv = run["settings_version_id"]
    industries = list(run["selected_industries"] or [])
    cell_radius = payload.get("cell_radius_m") or LS_CELL_RADIUS_M
    cells = search.build_area_cells(center_lat, center_lng, run["radius_meters"], cell_radius)
    by_ind, kw_industry = _load_ls_keywords(conn, sv, industries)
    excluded_types = {
        r["place_type"]
        for r in conn.execute(
            "SELECT place_type FROM prep_place_type_mappings WHERE settings_version_id=%s AND industry IS NULL",
            (sv,),
        ).fetchall()
    } if sv is not None else set()

    seen_place_ids: set[str] = set()
    created = 0
    held = 0

    def run_round(round_no: int, keywords: list[str]) -> int:
        nonlocal created, held
        round_new = 0
        for (kw, lat, lng) in search.build_search_list(keywords, cells):
            results = places.search_text(kw, lat=lat, lng=lng, radius_m=cell_radius)
            new_here = 0
            for pr in results:
                pid = pr.place_id
                if not pid or pid in seen_place_ids:
                    continue
                seen_place_ids.add(pid)
                action, _reason = search.classify_place(pr.types, pr.business_status, excluded_types)
                if action == "hold":
                    held += 1
                    continue
                street, city, state, zip5 = _parse_formatted_address(pr.formatted_address)
                conn.execute(
                    "INSERT INTO prep_source_records (run_id, distributor_id, label, name, street, city, state, "
                    "zip5, phone, website, place_id, lat, lng, industry, status, review_count) "
                    "VALUES (%s,%s,'local_search',%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,'prospect',%s)",
                    (run_id, distributor_id, pr.name, street or None, city or None, state or None, zip5 or None,
                     pr.phone or None, pr.website or None, pid, pr.lat, pr.lng,
                     kw_industry.get(kw.strip().lower()), pr.review_count or 0),
                )
                created += 1
                new_here += 1
                round_new += 1
            conn.execute(
                "INSERT INTO prep_search_log (run_id, keyword, area, round, results_count, new_place_ids) "
                "VALUES (%s,%s,%s,%s,%s,%s)",
                (run_id, kw, f"{lat},{lng}", round_no, len(results), new_here),
            )
        return round_new

    with conn.transaction():
        run_round(1, _round_keywords(by_ind, industries, 1))
        for rnd in range(2, LS_MAX_ROUNDS + 1):
            alt = _round_keywords(by_ind, industries, rnd)
            if not alt:
                break
            if run_round(rnd, alt) == 0:  # coverage: stop when a round adds nothing
                break

    log.info("local_search_discovery run=%s created=%s held=%s cells=%s", run_id, created, held, len(cells))
    return created


def _companies_with_open_reviews(conn: psycopg.Connection, run_id: Any) -> set:
    """Company ids carrying an open review item this run — resolved both via a
    review item's company_ids and via its source_record_id → prep_company_links.
    These are confirmed-but-not-reviewed and must stay out of the export. (M5, the
    retired contact spot-check, is ignored on older runs.)"""
    rows = conn.execute(
        """
        SELECT DISTINCT cl.company_id AS cid
          FROM prep_review_items ri
          JOIN prep_company_links cl
            ON cl.source_record_id = (ri.payload->>'source_record_id')::uuid
         WHERE ri.run_id=%s AND ri.status='open' AND ri.queue <> 'M5'
           AND (ri.payload->>'source_record_id') IS NOT NULL
        UNION
        SELECT DISTINCT (jsonb_array_elements_text(ri.company_ids))::uuid AS cid
          FROM prep_review_items ri
         WHERE ri.run_id=%s AND ri.status='open' AND ri.queue <> 'M5'
           AND ri.company_ids IS NOT NULL AND jsonb_typeof(ri.company_ids)='array'
        """,
        (run_id, run_id),
    ).fetchall()
    return {r["cid"] for r in rows}


def export_run(conn: psycopg.Connection, job: dict[str, Any]) -> int:
    """EX / OF-1: write the run's confirmed companies + their contacts to a
    prep_export_batch as companies.csv / contacts.csv text (dev store; a blob
    path replaces the inline text later). Held/in-review companies AND any company
    carrying an open review item (M1 match, M4 identity/blocked)
    are excluded until resolved; those stay 'ready' so they surface as needs-review
    and can be exported after the operator resolves them. Returns companies exported."""
    payload = job.get("payload") or {}
    run_id = payload.get("run_id") or job.get("run_id")
    run = conn.execute("SELECT distributor_id, tool FROM prep_runs WHERE id=%s", (run_id,)).fetchone()
    distributor_id = run["distributor_id"] if run else None
    source = (run["tool"] if run else None) or "local_search"

    flagged = _companies_with_open_reviews(conn, run_id)
    all_comps = conn.execute(
        "SELECT * FROM prep_companies WHERE run_id=%s AND pipeline_state IN ('ready','exported') ORDER BY name",
        (run_id,),
    ).fetchall()
    comps = [c for c in all_comps if c["id"] not in flagged]
    # The status belongs to the website the company kept, so match on the URL.
    site_status = {
        (r["company_id"], r["website"]): r["website_status"]
        for r in conn.execute(
            "SELECT l.company_id, s.website, s.website_status FROM prep_company_links l "
            "JOIN prep_source_records s ON s.id = l.source_record_id "
            "JOIN prep_companies c ON c.id = l.company_id WHERE c.run_id=%s AND s.website_status IS NOT NULL",
            (run_id,),
        ).fetchall()
    }
    # Same idea for residential / commercial: only the USPS result for the street
    # the company kept, and only when its records agree.
    addr_types: dict[Any, set[str]] = {}
    for r in conn.execute(
        "SELECT l.company_id, s.rdi FROM prep_company_links l "
        "JOIN prep_source_records s ON s.id = l.source_record_id "
        "JOIN prep_companies c ON c.id = l.company_id WHERE c.run_id=%s "
        "AND lower(s.rdi) IN ('residential','commercial') AND lower(trim(s.street)) = lower(trim(c.address))",
        (run_id,),
    ).fetchall():
        addr_types.setdefault(r["company_id"], set()).add(r["rdi"].lower())
    comp_rows: list[dict] = []
    cont_rows: list[dict] = []
    for c in comps:
        comp_rows.append(export.company_row(
            dict(c), source=source, owner_email=c.get("owner_email") or "",
            website_status=site_status.get((c["id"], c["website"])) or "",
            address_type=next(iter(addr_types[c["id"]])) if len(addr_types.get(c["id"], ())) == 1 else "",
        ))
        for k in conn.execute(
            "SELECT * FROM prep_contacts WHERE company_id=%s ORDER BY last_name, first_name", (c["id"],)
        ).fetchall():
            cont_rows.append(export.contact_row(dict(k), str(c["id"]), source_tool=source))

    companies_csv = export.to_csv(export.COMPANY_COLUMNS, comp_rows)
    contacts_csv = export.to_csv(export.CONTACT_COLUMNS, cont_rows)

    with conn.transaction():
        conn.execute(
            "DELETE FROM prep_export_rows WHERE batch_id IN (SELECT id FROM prep_export_batches WHERE run_id=%s)",
            (run_id,),
        )
        conn.execute("DELETE FROM prep_export_batches WHERE run_id=%s", (run_id,))
        batch_id = conn.execute(
            "INSERT INTO prep_export_batches (run_id, distributor_id, record_count, files) "
            "VALUES (%s,%s,%s,%s) RETURNING id",
            (run_id, distributor_id, len(comp_rows),
             json.dumps({"companies_csv": companies_csv, "contacts_csv": contacts_csv,
                         "companies_count": len(comp_rows), "contacts_count": len(cont_rows)})),
        ).fetchone()["id"]
        exported_ids = []
        for c, crow in zip(comps, comp_rows):
            conn.execute(
                "INSERT INTO prep_export_rows (batch_id, company_id, row) VALUES (%s,%s,%s)",
                (batch_id, c["id"], json.dumps(crow)),
            )
            exported_ids.append(c["id"])
        # Only the confirmed companies we just wrote move to 'exported'; flagged
        # ones stay 'ready' for review.
        if exported_ids:
            conn.execute(
                "UPDATE prep_companies SET pipeline_state='exported' "
                "WHERE run_id=%s AND pipeline_state='ready' AND id = ANY(%s)",
                (run_id, exported_ids),
            )

    log.info("export_run run=%s companies=%s contacts=%s", run_id, len(comp_rows), len(cont_rows))
    return len(comp_rows)


@register("flag_addresses")
def flag_addresses(conn: psycopg.Connection, job: dict[str, Any]) -> int:
    """Last cleanup step for every processor (VIO, local search, client): open an
    M4 review item for each company whose final address didn't pass the USPS
    check (Smarty) — no match, undeliverable, never checked, or no street — so a
    reviewer looks it up by hand. Cohort-excluded companies are skipped.
    Idempotent per run. Returns items opened."""
    payload = job.get("payload") or {}
    run_id = payload.get("run_id") or job.get("run_id")
    companies = conn.execute(
        "SELECT id, distributor_id, name, address, city, state, zip5 FROM prep_companies "
        "WHERE run_id=%s AND NOT excluded_from_cohort",
        (run_id,),
    ).fetchall()
    members: dict[Any, list] = {}
    for m in conn.execute(
        "SELECT l.company_id, s.street, s.zip5, s.address_status FROM prep_company_links l "
        "JOIN prep_source_records s ON s.id = l.source_record_id "
        "JOIN prep_companies c ON c.id = l.company_id WHERE c.run_id=%s",
        (run_id,),
    ).fetchall():
        members.setdefault(m["company_id"], []).append((m["street"], m["zip5"], m["address_status"]))

    opened = 0
    with conn.transaction():
        conn.execute(
            "DELETE FROM prep_review_items WHERE run_id=%s AND queue='M4' AND payload->>'kind'='address_check'",
            (run_id,),
        )
        for c in companies:
            reason = cleanup.company_address_flag(c["address"], c["zip5"], members.get(c["id"], []))
            if not reason:
                continue
            conn.execute(
                "INSERT INTO prep_review_items (run_id, distributor_id, queue, company_ids, payload, status) "
                "VALUES (%s,%s,'M4',%s,%s,'open')",
                (
                    run_id, c["distributor_id"], json.dumps([str(c["id"])]),
                    json.dumps({
                        "kind": "address_check", "reason": reason, "record_name": c["name"],
                        "address": {"street": c["address"], "city": c["city"], "state": c["state"], "zip5": c["zip5"]},
                    }),
                ),
            )
            opened += 1
    log.info("flag_addresses run=%s flagged=%s of %s", run_id, opened, len(companies))
    return opened


# The LS pipeline, in PRD order: discover → verify/crawl the website →
# website-as-source-of-truth for address/phone → contacts → address check
# (USPS-standardize the chosen address) → assemble (dedupe + priority) → flag
# addresses that didn't pass the check for manual review → export.
@register("local_search")
def local_search(conn: psycopg.Connection, job: dict[str, Any]) -> int:
    """Run the whole local search processor for a run, then export. Sets the run
    status to review when any review item is open, else complete. Returns
    companies exported."""
    payload = job.get("payload") or {}
    run_id = payload.get("run_id") or job.get("run_id")
    conn.execute(
        "UPDATE prep_runs SET status='running', started_at=COALESCE(started_at, now()) WHERE id=%s", (run_id,)
    )
    for stage in _LS_STAGES:
        stage(conn, job)
    exported = export_run(conn, job)
    open_reviews = conn.execute(
        _OPEN_REVIEWS_SQL, (run_id,)
    ).fetchone()["n"]
    conn.execute(
        "UPDATE prep_runs SET status=%s, finished_at=now() WHERE id=%s",
        ("review" if open_reviews else "complete", run_id),
    )
    log.info("local_search run=%s exported=%s open_reviews=%s", run_id, exported, open_reviews)
    return exported


# ---------------------------------------------------------------------------
# VIO processor (Phase 2): ingest + orchestrator
# ---------------------------------------------------------------------------

def _vio_m2_item(conn: psycopg.Connection, run_id: Any, distributor_id: Any, kind: str, payload: dict) -> None:
    conn.execute(
        "INSERT INTO prep_review_items (run_id, distributor_id, queue, company_ids, payload, status) "
        "VALUES (%s,%s,'M2',%s,%s,'open')",
        (run_id, distributor_id, json.dumps([]), json.dumps({"kind": kind, **payload})),
    )


@register("vio_ingest")
def vio_ingest(conn: psycopg.Connection, job: dict[str, Any]) -> int:
    """VP-2/3/4/6: roll the run's VIO workbook into one source record per
    company+address, apply industry selection (VP-3), the entity check (VP-4) and
    VIO name handling (VP-6). Opens grouped M3 entity-check items and M2 items for
    unmapped SICs + unknown abbreviations. Records whose industry isn't selected are
    set aside (counted, not stored). Idempotent per run."""
    import base64
    import io

    payload = job.get("payload") or {}
    run_id = payload.get("run_id") or job.get("run_id")
    run = conn.execute(
        "SELECT distributor_id, settings_version_id, selected_industries FROM prep_runs WHERE id=%s", (run_id,)
    ).fetchone()
    if not run:
        raise RuntimeError(f"vio_ingest: run {run_id} not found")
    distributor_id = run["distributor_id"]
    sv = run["settings_version_id"]
    selected = set(run["selected_industries"] or []) or None
    _free, industries, sic_map = _load_reference(conn, sv)
    abbrev = _load_abbrev(conn, sv)

    f = conn.execute(
        "SELECT content FROM prep_source_files WHERE run_id=%s AND kind='vio' "
        "ORDER BY created_at DESC LIMIT 1",
        (run_id,),
    ).fetchone()
    if not f or not f["content"]:
        raise RuntimeError(f"vio_ingest: no VIO workbook stored for run {run_id}")
    data = base64.b64decode(f["content"])

    companies = vio.roll_up(vio.read_vio_rows(io.BytesIO(data)))
    vio.apply_industry_selection(companies, selected, industries, sic_map)
    vio.apply_entity_check(companies)

    set_aside = 0
    inserted = 0
    flags: dict[str, list[str]] = {"person": [], "holding_company": []}
    unmapped: Counter = Counter()

    with conn.transaction():
        conn.execute(
            "DELETE FROM prep_contacts WHERE source_record_id IN "
            "(SELECT id FROM prep_source_records WHERE run_id=%s)",
            (run_id,),
        )
        conn.execute("DELETE FROM prep_source_records WHERE run_id=%s", (run_id,))
        conn.execute(
            "DELETE FROM prep_review_items WHERE run_id=%s AND queue IN ('M2','M3','M4')", (run_id,)
        )

        for c in companies:
            status = c["industry_status"]
            if status == "industry not selected":
                set_aside += 1
                continue
            if status == "unmapped":
                unmapped[c.get("sic4_desc") or "(blank)"] += 1
            trunc = bool(c["name_truncated"])
            display = vio.fallback_display_name(c["reg_name"], abbrev, truncated=trunc) or c["reg_name"]
            rid = conn.execute(
                "INSERT INTO prep_source_records (run_id, distributor_id, label, name, street, city, state, zip5, "
                "phone, industry, status, total_vehicles, truck_count, van_count, fleet_text, name_truncated, "
                "entity_flag, industry_status, sic) "
                "VALUES (%s,%s,'vio',%s,%s,%s,%s,%s,%s,%s,'prospect',%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id",
                (run_id, distributor_id, display, c["street"], c["city"], c["state"], c["zip5"], c["phone"],
                 c["industry"], c["total_vehicles"], c["truck_count"], c["van_count"], c["fleet"],
                 trunc, c["entity_flag"], status, c.get("sic4_desc")),
            ).fetchone()["id"]
            inserted += 1
            if c.get("first_name") or c.get("last_name"):
                conn.execute(
                    "INSERT INTO prep_contacts (source_record_id, first_name, last_name, title, source, "
                    "is_suggested_decision_maker) VALUES (%s,%s,%s,%s,'source',false)",
                    (rid, cleanup.person_name(c.get("first_name"), first=True), cleanup.person_name(c.get("last_name")),
                     cleanup.person_title(c.get("title"))),
                )
            if c["entity_flag"]:
                flags[c["entity_flag"]].append(str(rid))

        # entity_flag is stored on each record; assemble_companies groups the flagged
        # companies into the M3 review items (it needs the assembled company ids).
        if unmapped:
            _vio_m2_item(conn, run_id, distributor_id, "unmapped_sic",
                         {"items": unmapped.most_common(100), "count": len(unmapped)})
        unknown = vio.find_unknown_abbreviations([c["reg_name"] for c in companies], abbrev)
        if unknown:
            _vio_m2_item(conn, run_id, distributor_id, "vio_abbreviations",
                         {"words": unknown[:100], "count": len(unknown)})

    log.info("vio_ingest run=%s inserted=%s set_aside=%s flagged=%s unmapped_sic=%s",
             run_id, inserted, set_aside, {k: len(v) for k, v in flags.items()}, len(unmapped))
    return inserted


@register("flag_unconfirmed")
def flag_unconfirmed(conn: psycopg.Connection, job: dict[str, Any]) -> int:
    """VIO: "confirmed" is earned, not assumed. Open an M4 item for everything
    still unsettled about a company's listing, website or industry
    (listing.open_questions). A company built from several registrations is judged
    on its best one, among those whose website and industry it carries. Idempotent per run. Returns items opened."""
    payload = job.get("payload") or {}
    run_id = payload.get("run_id") or job.get("run_id")
    by_company: dict[Any, list] = {}
    for r in conn.execute(
        "SELECT c.id AS company_id, c.distributor_id, c.website AS company_website, c.industry AS company_industry, "
        "s.website, s.industry, s.website_status, "
        "s.secondary_values FROM prep_companies c JOIN prep_company_links l ON l.company_id = c.id "
        "JOIN prep_source_records s ON s.id = l.source_record_id "
        "WHERE c.run_id=%s AND s.label='vio' AND NOT c.excluded_from_cohort ORDER BY s.created_at, s.id",
        (run_id,),
    ).fetchall():
        by_company.setdefault(r["company_id"], []).append(r)

    opened = 0
    with conn.transaction():
        conn.execute(
            "DELETE FROM prep_review_items WHERE run_id=%s AND queue='M4' "
            "AND payload->>'kind' IN ('listing','website','industry')",
            (run_id,),
        )
        for company_id, members in by_company.items():
            questions = min(
                (
                    listing.open_questions(
                        _vio_match(m), m["website"], m["website_status"],
                        (m["secondary_values"] or {}).get("industry") or {},
                    )
                    for m in (
                        [m for m in members
                         if m["website"] == m["company_website"] and m["industry"] == m["company_industry"]]
                        or members
                    )
                ),
                key=len,
            )
            vio_side = _vio_values(members[0])
            for q in questions:
                conn.execute(
                    "INSERT INTO prep_review_items (run_id, distributor_id, queue, company_ids, payload, status) "
                    "VALUES (%s,%s,'M4',%s,%s,'open')",
                    (run_id, members[0]["distributor_id"], json.dumps([str(company_id)]),
                     json.dumps({**q, "record_name": vio_side.get("name"), "vio": vio_side})),
                )
                opened += 1
    log.info("flag_unconfirmed run=%s items=%s companies=%s", run_id, opened, len(by_company))
    return opened


@register("flag_unknown_industry")
def flag_unknown_industry(conn: psycopg.Connection, job: dict[str, Any]) -> int:
    """Every processor: a company whose industry is blank or not on L2's list is
    never confirmed. Open an M4 item for each one that doesn't have it yet.
    Returns items opened."""
    payload = job.get("payload") or {}
    run_id = payload.get("run_id") or job.get("run_id")
    run = conn.execute("SELECT settings_version_id FROM prep_runs WHERE id=%s", (run_id,)).fetchone()
    _free, industries, _sic = _load_reference(conn, run["settings_version_id"] if run else None)
    known = {i.lower() for i in industries}
    opened = 0
    with conn.transaction():
        for c in conn.execute(
            "SELECT id, distributor_id, name, industry FROM prep_companies c WHERE run_id=%s AND NOT excluded_from_cohort "
            "AND NOT EXISTS (SELECT 1 FROM prep_review_items i WHERE i.run_id=c.run_id AND i.status='open' "
            "AND i.payload->>'reason'='industry_unknown' AND i.company_ids @> to_jsonb(c.id::text))",
            (run_id,),
        ).fetchall():
            label = (c["industry"] or "").strip()
            if label and (not known or label.lower() in known):
                continue
            conn.execute(
                "INSERT INTO prep_review_items (run_id, distributor_id, queue, company_ids, payload, status) "
                "VALUES (%s,%s,'M4',%s,%s,'open')",
                (run_id, c["distributor_id"], json.dumps([str(c["id"])]),
                 json.dumps({"kind": "industry", "reason": "industry_unknown", "value": label or None,
                             "record_name": c["name"]})),
            )
            opened += 1
    log.info("flag_unknown_industry run=%s items=%s", run_id, opened)
    return opened


_LS_STAGES = (local_search_discovery, clean_up, website_discovery, website_crawl,
              name_check, local_search_names, site_contact, extract_contacts, address_check, assemble_companies,
              flag_addresses, flag_site_mismatch, flag_unknown_industry)


# Best source first: find the Google listing by name, read its website, then fill
# the record from the website, Google and the registration, in that order.
_VIO_STAGES = (vio_ingest, clean_up, places_lookup, website_discovery, website_crawl,
               name_check, vio_profile, site_contact, vio_contact_phone, extract_contacts, address_check,
               assemble_companies, flag_addresses, flag_unconfirmed, flag_unknown_industry)


@register("vio")
def vio_run(conn: psycopg.Connection, job: dict[str, Any]) -> int:
    """Run the whole VIO processor for a run, then export. Mirrors local_search
    but starts from the workbook roll-up (vio_ingest) and adds places_lookup, since
    VIO records have no Place ID. Sets the run status review/complete."""
    payload = job.get("payload") or {}
    run_id = payload.get("run_id") or job.get("run_id")
    conn.execute(
        "UPDATE prep_runs SET status='running', started_at=COALESCE(started_at, now()) WHERE id=%s", (run_id,)
    )
    for stage in _VIO_STAGES:
        stage(conn, job)
    exported = export_run(conn, job)
    open_reviews = conn.execute(
        _OPEN_REVIEWS_SQL, (run_id,)
    ).fetchone()["n"]
    conn.execute(
        "UPDATE prep_runs SET status=%s, finished_at=now() WHERE id=%s",
        ("review" if open_reviews else "complete", run_id),
    )
    log.info("vio run=%s exported=%s open_reviews=%s", run_id, exported, open_reviews)
    return exported


# ---------------------------------------------------------------------------
# Client data processor (Phase 2, CP-1..3)
# ---------------------------------------------------------------------------
# The admin action applies the SH-1 mapping and writes one staging record per
# client row (label 'client', status + owner from the file) plus its source
# contact, then enqueues the `client` job. Client values always win (CP-2):
# every enrichment stage below only fills fields the client left empty and keeps
# what Google / the website said as secondary values (prep_field_values).


def _place_type_industries(conn: psycopg.Connection, sv: Any) -> dict[str, str]:
    if sv is None:
        return {}
    return {
        r["place_type"]: r["industry"]
        for r in conn.execute(
            "SELECT place_type, industry FROM prep_place_type_mappings "
            "WHERE settings_version_id=%s AND industry IS NOT NULL",
            (sv,),
        ).fetchall()
    }


@register("client_prepare")
def client_prepare(conn: psycopg.Connection, job: dict[str, Any]) -> int:
    """After SH-2 clean-up: normalize the client's source contacts (email,
    phone), take a website candidate from contact email domains when the client
    gave none (SH-4 step 2, free-mail skipped), and open one M2 item listing
    industry labels that don't map to L2's list (SH-2: unmapped → review).
    Idempotent. Returns records prepared."""
    payload = job.get("payload") or {}
    run_id = payload.get("run_id") or job.get("run_id")
    run = conn.execute("SELECT distributor_id, settings_version_id FROM prep_runs WHERE id=%s", (run_id,)).fetchone()
    if not run:
        raise RuntimeError(f"client_prepare: run {run_id} not found")
    free, industries, _sic = _load_reference(conn, run["settings_version_id"])

    rows = conn.execute(
        "SELECT id, website, industry, secondary_values FROM prep_source_records WHERE run_id=%s", (run_id,)
    ).fetchall()
    unmapped: Counter = Counter()
    from_email = 0
    with conn.transaction():
        conn.execute(
            "DELETE FROM prep_review_items WHERE run_id=%s AND queue='M2' AND payload->>'kind'='unmapped_industry'",
            (run_id,),
        )
        for r in rows:
            cts = conn.execute(
                "SELECT id, email, phone FROM prep_contacts WHERE source_record_id=%s AND source='source'", (r["id"],)
            ).fetchall()
            for c in cts:
                conn.execute(
                    "UPDATE prep_contacts SET email=%s, phone=%s WHERE id=%s",
                    (cleanup.normalize_email(c["email"]), cleanup.normalize_phone(c["phone"]), c["id"]),
                )
            if not (r["website"] or "").strip():
                root = client.email_domain_website([c["email"] for c in cts], free)
                if root:
                    sv = client.secondary(r["secondary_values"])
                    sv["website"] = {**sv["website"], "website": root}
                    sv["filled"]["website"] = "website"
                    conn.execute(
                        "UPDATE prep_source_records SET website=%s, root_domain=%s, secondary_values=%s WHERE id=%s",
                        (f"https://{root}/", root, json.dumps(sv), r["id"]),
                    )
                    from_email += 1
            if r["industry"] and industries and r["industry"] not in industries:
                unmapped[r["industry"]] += 1
        if unmapped:
            conn.execute(
                "INSERT INTO prep_review_items (run_id, distributor_id, queue, company_ids, payload, status) "
                "VALUES (%s,%s,'M2',%s,%s,'open')",
                (run_id, run["distributor_id"], json.dumps([]),
                 json.dumps({"kind": "unmapped_industry", "items": unmapped.most_common(100), "count": len(unmapped)})),
            )
    log.info("client_prepare run=%s records=%s website_from_email=%s unmapped_industry=%s",
             run_id, len(rows), from_email, len(unmapped))
    return len(rows)


@register("client_places")
def client_places(conn: psycopg.Connection, job: dict[str, Any]) -> int:
    """SH-8 for client records, CP-2 style: look each record up (name + phone,
    then name + city), accept the hit only when the phone matches or the name
    agrees (so a wrong business never fills a client blank), attach Place ID,
    coordinates and review count, and fill ONLY empty fields (phone, website,
    industry from the place type, address as a group). Google's values are kept
    as secondary values. Returns records matched to a place."""
    payload = job.get("payload") or {}
    run_id = payload.get("run_id") or job.get("run_id")
    run = conn.execute("SELECT settings_version_id FROM prep_runs WHERE id=%s", (run_id,)).fetchone()
    sv_id = run["settings_version_id"] if run else None
    abbrev = _load_abbrev(conn, sv_id)
    type_map = _place_type_industries(conn, sv_id)
    places = get_places()
    run_states = _run_target_states(conn, run_id)

    rows = conn.execute(
        "SELECT id, name, street, unit, city, state, zip5, phone, website, industry, place_id, secondary_values "
        "FROM prep_source_records WHERE run_id=%s",
        (run_id,),
    ).fetchall()
    found = 0
    with conn.transaction():
        for r in rows:
            name = (r["name"] or "").strip()
            if r["place_id"] or not name:
                continue
            res = _places_search_best(
                places, name, (r["phone"] or "").strip(), (r["city"] or "").strip(), (r["state"] or "").strip(),
                region.allowed_states(run_states, r["state"]),
            )
            if res is None:
                continue
            g_phone = cleanup.normalize_phone(res.phone)
            score, dmatch, _ = namecheck.best_name_match(name, [res.name], abbrev, namecheck.DEFAULT_GENERIC_WORDS)
            if not ((g_phone and g_phone == r["phone"]) or dmatch or score >= 0.6):
                continue  # not confidently the same business
            street, city, state, zip5 = _parse_formatted_address(res.formatted_address)
            cand = {
                "name": res.name,
                "phone": g_phone,
                "website": res.website or None,
                "street": cleanup.titlecase_address(cleanup.strip_po_box(street)) or None,
                "city": cleanup.titlecase_name(city) or None,
                "state": cleanup.normalize_state(state) or None,
                "zip5": cleanup.normalize_zip(zip5) or None,
                "industry": next((type_map[t] for t in res.types if t in type_map), None),
            }
            sv = client.secondary(r["secondary_values"])
            updates = client.fill_blanks(dict(r), cand, "places", sv)
            if "website" in updates:
                updates["root_domain"] = cleanup.root_domain(updates["website"])
            sets = ", ".join(f"{k}=%s" for k in updates)
            conn.execute(
                "UPDATE prep_source_records SET place_id=%s, lat=COALESCE(lat, %s), lng=COALESCE(lng, %s), "
                f"review_count=%s, secondary_values=%s{', ' + sets if sets else ''} WHERE id=%s",
                (res.place_id, res.lat, res.lng, res.review_count, json.dumps(sv), *updates.values(), r["id"]),
            )
            found += 1
    log.info("client_places run=%s found=%s", run_id, found)
    return found


@register("client_site_fill")
def client_site_fill(conn: psycopg.Connection, job: dict[str, Any]) -> int:
    """'Missing data filled' from the business's own (verified) website, CP-2
    style: only for records still missing a street or phone, AI picks the site
    location that matches the client record; a confident match fills ONLY the
    empty fields (address as a group). An unconfident match is kept as a
    secondary value only. Unlike the LS/VIO site_contact stage this never
    replaces a client value. Returns records with a field filled."""
    payload = job.get("payload") or {}
    run_id = payload.get("run_id") or job.get("run_id")
    ai = get_ai()
    run_states = _run_target_states(conn, run_id)
    rows = conn.execute(
        "SELECT id, name, street, unit, city, state, zip5, phone, root_domain, secondary_values "
        "FROM prep_source_records WHERE run_id=%s AND website_status='verified' "
        "AND root_domain IS NOT NULL AND root_domain <> '' "
        "AND (COALESCE(street,'')='' OR COALESCE(phone,'')='')",
        (run_id,),
    ).fetchall()
    filled = 0
    with conn.transaction():
        for r in rows:
            pages = conn.execute(
                "SELECT content FROM prep_web_pages WHERE root_domain=%s", (r["root_domain"],)
            ).fetchall()
            if not pages:
                continue
            text = crawl.extract_text(" ".join((p["content"] or "") for p in pages))
            anchor = {f: r[f] for f in ("name", "street", "unit", "city", "state", "zip5", "phone")}
            res = ai.complete(
                AiRequest(
                    purpose="site_location",
                    system=sitecontact.SITE_LOCATION_SYSTEM,
                    prompt=sitecontact.site_location_prompt(anchor, text),
                    max_tokens=600,
                )
            )
            conn.execute(
                "INSERT INTO prep_ai_calls (run_id, purpose, model, tokens, result) VALUES (%s,'site_location',%s,%s,%s)",
                (run_id, res.model, res.input_tokens + res.output_tokens,
                 json.dumps({"domain": r["root_domain"], "stage": "client_site_fill"})),
            )
            parsed = _parse_json(res.text)
            decision = sitecontact.decide_site_contact(anchor, parsed)
            # A site address outside the run's states is never used to fill the record.
            decision = sitecontact.keep_in_region(decision, anchor, region.allowed_states(run_states, r["state"]))
            if decision["source"] == sitecontact.SRC_GOOGLE or decision["reason"] == sitecontact.REASON_OUT_OF_REGION:
                continue  # nothing usable (or nothing in-region) on the site
            site = sitecontact._map_site_location((parsed or {}).get("matched") or (parsed or {}).get("location") or {})
            cand = {
                "street": cleanup.titlecase_address(site.get("street")) or None,
                "unit": site.get("unit") or None,
                "city": cleanup.titlecase_name(site.get("city") or "") or None,
                "state": cleanup.normalize_state(site.get("state")) or None,
                "zip5": cleanup.normalize_zip(site.get("zip5")) or None,
                "phone": cleanup.normalize_phone(site.get("phone")),
            }
            sv = client.secondary(r["secondary_values"])
            if decision["source"] == sitecontact.SRC_WEBSITE:
                updates = client.fill_blanks(dict(r), cand, "website", sv)
            else:  # nearest location, no confident match — keep as a secondary value only
                sv["website"] = {**sv["website"], **{k: v for k, v in cand.items() if v}}
                updates = {}
            extra = ", address_status=NULL" if "street" in updates else ""
            sets = "".join(f", {k}=%s" for k in updates)
            conn.execute(
                f"UPDATE prep_source_records SET secondary_values=%s{sets}{extra} WHERE id=%s",
                (json.dumps(sv), *updates.values(), r["id"]),
            )
            if updates:
                filled += 1
    log.info("client_site_fill run=%s candidates=%s filled=%s", run_id, len(rows), filled)
    return filled


@register("client_field_values")
def client_field_values(conn: psycopg.Connection, job: dict[str, Any]) -> int:
    """CP-2 provenance: after assembly, record every value seen for each company
    field (client / places / website) in prep_field_values, with the exported one
    marked selected. Idempotent per run. Returns rows written."""
    payload = job.get("payload") or {}
    run_id = payload.get("run_id") or job.get("run_id")
    comps = conn.execute("SELECT * FROM prep_companies WHERE run_id=%s", (run_id,)).fetchall()
    written = 0
    with conn.transaction():
        conn.execute(
            "DELETE FROM prep_field_values WHERE company_id IN (SELECT id FROM prep_companies WHERE run_id=%s)",
            (run_id,),
        )
        for c in comps:
            recs = conn.execute(
                "SELECT sr.* FROM prep_company_links cl JOIN prep_source_records sr ON sr.id = cl.source_record_id "
                "WHERE cl.company_id=%s ORDER BY sr.created_at, sr.id",
                (c["id"],),
            ).fetchall()
            recs = [dict(r) for r in recs]
            svs = [client.secondary(r["secondary_values"]) for r in recs]
            for fv in client.field_value_rows(dict(c), svs, recs):
                conn.execute(
                    "INSERT INTO prep_field_values (company_id, field, value, source, collected_at, selected) "
                    "VALUES (%s,%s,%s,%s,now(),%s)",
                    (c["id"], fv["field"], fv["value"], fv["source"], fv["selected"]),
                )
                written += 1
    log.info("client_field_values run=%s rows=%s", run_id, written)
    return written


# Client pipeline, in PRD order: clean-up → (contacts, email-domain website,
# unmapped industries) → Places (fill blanks) → website discovery → crawl → name
# check → fill blanks from the verified site → website contacts → address check →
# dedupe + priority → provenance → export.
_CLIENT_STAGES = (clean_up, client_prepare, client_places, website_discovery, website_crawl, name_check,
                  client_site_fill, extract_contacts, address_check, assemble_companies, client_field_values,
                  flag_addresses, flag_unknown_industry)


@register("client")
def client_run(conn: psycopg.Connection, job: dict[str, Any]) -> int:
    """Run the whole client data processor for a run, then export. Sets the run
    status review/complete like the other tools."""
    payload = job.get("payload") or {}
    run_id = payload.get("run_id") or job.get("run_id")
    conn.execute(
        "UPDATE prep_runs SET status='running', started_at=COALESCE(started_at, now()) WHERE id=%s", (run_id,)
    )
    for stage in _CLIENT_STAGES:
        stage(conn, job)
    exported = export_run(conn, job)
    open_reviews = conn.execute(
        _OPEN_REVIEWS_SQL, (run_id,)
    ).fetchone()["n"]
    conn.execute(
        "UPDATE prep_runs SET status=%s, finished_at=now() WHERE id=%s",
        ("review" if open_reviews else "complete", run_id),
    )
    log.info("client run=%s exported=%s open_reviews=%s", run_id, exported, open_reviews)
    return exported
