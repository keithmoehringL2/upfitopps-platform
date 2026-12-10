"""Concrete stage handlers. Importing this module registers them (via @register).
__main__ imports it so the worker knows them. Piece 11 adds `clean_up` (SH-2).
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

import psycopg

from . import cleanup, contacts, crawl, namecheck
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
            # Store raw HTML — SH-7 reads metadata (title/og/schema/h1), SH-9 reads
            # extracted text. A blob backend can replace this via storage_path.
            page_type = crawl.classify_page_type(url, "", keyword_map)
            content_hash = hashlib.sha1(fr.text.encode("utf-8", "ignore")).hexdigest()
            conn.execute(
                "INSERT INTO prep_web_pages (root_domain, url, page_type, fetched_at, content_hash, content, rendered) "
                "VALUES (%s, %s, %s, now(), %s, %s, %s) "
                "ON CONFLICT (url) DO UPDATE SET page_type=EXCLUDED.page_type, fetched_at=now(), "
                "content_hash=EXCLUDED.content_hash, content=EXCLUDED.content, rendered=EXCLUDED.rendered",
                (domain, url, page_type, content_hash, fr.text, fr.rendered),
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
            text = crawl.extract_text(" ".join((p["content"] or "") for p in pages))
            name_ok = _provisional_name_match(r["name"] or "", text)
            signal = crawl.phone_on_page(text, r["phone"]) or crawl.address_on_page(text, r["street"], r["zip5"])
            conn.execute(
                "UPDATE prep_source_records SET website_status=%s WHERE id=%s",
                (crawl.website_status(True, name_ok, signal), r["id"]),
            )
            statused += 1

    log.info("website_crawl run=%s domains_crawled=%s statused=%s", run_id, crawled, statused)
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
    ai_cache: dict[str, Optional[dict]] = {}

    rows = conn.execute(
        "SELECT id, distributor_id, name, root_domain, phone, street, zip5 FROM prep_source_records "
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
            signal = crawl.phone_on_page(text, r["phone"]) or crawl.address_on_page(text, r["street"], r["zip5"])
            score, dmatch, _matched = namecheck.best_name_match(r["name"] or "", site_names, abbrev, generic)
            band = namecheck.name_band(score, dmatch, signal)

            if band == "pass":
                outcome = "pass"
            elif band == "fail":
                outcome = "fail"
            else:  # ai band — one call per domain, cached; stub → unsure → review
                if rd not in ai_cache:
                    ai_res = ai.complete(
                        AiRequest(
                            purpose="name_check",
                            prompt=_name_check_prompt(r["name"] or "", site_names, text),
                            system=_NAME_CHECK_SYSTEM,
                            max_tokens=400,
                        )
                    )
                    ai_cache[rd] = _parse_json(ai_res.text)
                    conn.execute(
                        "INSERT INTO prep_ai_calls (run_id, purpose, model, tokens, result) VALUES (%s,%s,%s,%s,%s)",
                        (
                            run_id,
                            "name_check",
                            ai_res.model,
                            (ai_res.input_tokens + ai_res.output_tokens),
                            json.dumps({"domain": rd, "parsed": ai_cache[rd]}),
                        ),
                    )
                res = ai_cache[rd] or {}
                same, rel = res.get("same_business"), res.get("relationship")
                if same == "yes" and rel in ("same_business", None):
                    outcome = "pass"
                elif same == "no":
                    outcome = "fail"
                else:
                    outcome = "review"

            # A name match with no phone/address on the site always goes to review.
            if outcome == "pass" and not signal:
                outcome = "review"

            if outcome == "pass":
                status = "verified"  # signal guaranteed true here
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
            assessed += 1

    log.info("name_check run=%s assessed=%s", run_id, assessed)
    return assessed


_PASS_A_SYSTEM = "You extract people, services, locations and areas served from a business website. Answer only with JSON."
_PASS_B_SYSTEM = "You extract people from a commercial business's website and judge current vs historical. Answer only with JSON."


def _pass_a_prompt(name: str, text: str) -> str:
    return (
        f"Company: {name}.\nWebsite text (truncated):\n{text[:6000]}\n\n"
        'Return ONLY JSON {"people":[{"first_name":"","last_name":"","title_as_written":"",'
        '"role_category":"owner|executive|fleet_or_operations|purchasing|office|sales|technician|other",'
        '"current_status":"current|historical|unclear","email":"","phone":"",'
        '"evidence_quote":"<=25 words","evidence_url":""}],"services":[],"locations":[],"areas_served":[]}. '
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
        'company-history paragraph, use "unclear". Never infer a person who isn\'t named. Return [] if none.'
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
            text = crawl.extract_text(" ".join((p["content"] or "") for p in pages))

            if rd not in domain_people:
                a = ai.complete(
                    AiRequest(purpose="contacts_pass_a", prompt=_pass_a_prompt(r["name"] or "", text),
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
