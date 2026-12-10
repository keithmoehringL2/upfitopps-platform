"""Pure unit tests for worker.crawl. Run: python3 -m tests.test_crawl"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from worker import crawl as cr  # noqa: E402

passed = 0
failed = 0


def check(name, got, want):
    global passed, failed
    if got == want:
        passed += 1
    else:
        failed += 1
        print(f"FAIL: {name}\n   got:  {got!r}\n   want: {want!r}")


HTML = """<!doctype html><html><head><title> Acme Plumbing | Home </title>
<style>.x{color:red}</style></head><body>
<h1>Acme Plumbing</h1>
<p>Call (216) 555-1212 — 123 Main St, Cleveland OH 44101</p>
<a href="/about-us">About Us</a>
<a href="/contact">Contact</a>
<a href="https://facebook.com/acme">Facebook</a>
<a href="https://acme.com/services">Our Services</a>
<a href="mailto:info@acme.com">Email</a>
<script>var x = 'ignore me';</script>
</body></html>"""

# title + text
check("title", cr.extract_title(HTML), "Acme Plumbing | Home")
txt = cr.extract_text(HTML)
check("text has body", "Acme Plumbing" in txt and "123 Main St" in txt, True)
check("text drops script", "ignore me" not in txt, True)
check("text drops style", "color:red" not in txt, True)

# links: same-domain only, absolute, no mailto/social-of-other-domain
links = cr.extract_links(HTML, "https://acme.com/")
urls = [u for u, _ in links]
check("link about abs", "https://acme.com/about-us" in urls, True)
check("link contact abs", "https://acme.com/contact" in urls, True)
check("link services abs", "https://acme.com/services" in urls, True)
check("link excludes facebook", "https://facebook.com/acme" not in urls, True)
check("link excludes mailto", all(not u.startswith("mailto") for u in urls), True)

# classify
km = cr.DEFAULT_PAGE_KEYWORDS
check("classify contact", cr.classify_page_type("https://acme.com/contact", "Contact", km), "contact")
check("classify about", cr.classify_page_type("https://acme.com/about-us", "About Us", km), "about")
check("classify services", cr.classify_page_type("https://acme.com/services", "Our Services", km), "services")
check("classify none", cr.classify_page_type("https://acme.com/blog/post-1", "A Post", km), None)

# sitemap
sm = "<urlset><url><loc>https://acme.com/team</loc></url><url><loc>https://other.com/x</loc></url></urlset>"
check("sitemap same domain only", cr.parse_sitemap(sm, "https://acme.com/"), ["https://acme.com/team"])

# common urls
check("common urls", cr.common_urls("https://acme.com/page"),
      ["https://acme.com/contact", "https://acme.com/contact-us", "https://acme.com/about", "https://acme.com/team"])

# signals
check("phone on page", cr.phone_on_page(txt, "+12165551212"), True)
check("phone not on page", cr.phone_on_page(txt, "+13305559999"), False)
check("address by zip", cr.address_on_page(txt, None, "44101"), True)
check("address by street", cr.address_on_page("come to 123 main street today", "123 Main St", None), True)
check("address absent", cr.address_on_page("no address here", "999 Foo Rd", "00000"), False)

# render fallback
check("needs render thin", cr.needs_render(True, "<html><body>hi</body></html>"), True)
check("needs render full", cr.needs_render(True, "<html><body>" + ("word " * 100) + "</body></html>"), False)
check("needs render not ok", cr.needs_render(False, ""), False)

# status
check("status none", cr.website_status(False, False, False), "none")
check("status rejected", cr.website_status(True, False, True), "rejected")
check("status name_only", cr.website_status(True, True, False), "name_only")
check("status verified", cr.website_status(True, True, True), "verified")

# plan_crawl_urls: home first, classified links, then commons, <=max
plan = cr.plan_crawl_urls(
    "https://acme.com/",
    links,
    ["https://acme.com/locations"],
    km,
    max_pages=15,
)
check("plan home first", plan[0], "https://acme.com/")
check("plan has about", "https://acme.com/about-us" in plan, True)
check("plan has services", "https://acme.com/services" in plan, True)
check("plan has sitemap locations", "https://acme.com/locations" in plan, True)
check("plan excludes facebook", "https://facebook.com/acme" not in plan, True)
check("plan respects cap", len(cr.plan_crawl_urls("https://acme.com/", links, [], km, max_pages=2)), 2)

print(f"\n{passed} passed, {failed} failed")
sys.exit(0 if failed == 0 else 1)
