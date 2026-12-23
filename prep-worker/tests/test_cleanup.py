"""Pure unit tests for worker.cleanup. Run: python3 -m tests.test_cleanup
(from prep-worker/). No pytest / no deps needed."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from worker import cleanup as c  # noqa: E402

passed = 0
failed = 0


def check(name, got, want):
    global passed, failed
    if got == want:
        passed += 1
    else:
        failed += 1
        print(f"FAIL: {name}\n   got:  {got!r}\n   want: {want!r}")


# people
for raw, want in {"MCDONALD": "McDonald", "O'BRIEN": "O'Brien", "ESCOBAR-SMITH": "Escobar-Smith", "DE LA ROSA": "De La Rosa",
                  "MACIAS": "Macias", "ST CLAIR": "St Clair", "SMITH JR": "Smith Jr", "SMITH III": "Smith III", "GARCIA V": "Garcia V",
                  "NG": "Ng", "deVries": "deVries", "": ""}.items():
    check(f"last name {raw}", c.person_name(raw), want)
for raw, want in {"WILLIAM": "William", "AJ": "AJ", "JD": "JD", "AL": "Al", "TY": "Ty", "D": "D", "Sam": "Sam"}.items():
    check(f"first name {raw}", c.person_name(raw, first=True), want)
for raw, want in {"CHIEF EXECUTIVE OFFICER": "Chief Executive Officer", "PRESIDENT/CEO": "President/CEO", "VICE-PRESIDENT": "Vice-President",
                  "BOARD OF DIRECTORS": "Board of Directors", "CEO": "CEO", "Owner": "Owner"}.items():
    check(f"title {raw}", c.person_title(raw), want)

# names
check("name trim+title", c.normalize_name("  acme  PLUMBING  "), "Acme Plumbing")
check("name legal suffix", c.normalize_name("Acme Plumbing, LLC"), "Acme Plumbing")
check("name legal suffix inc.", c.normalize_name("ACME PLUMBING INC."), "Acme Plumbing")
check("name dba keeps Y", c.normalize_name("Smith Holdings dba Joe's Plumbing"), "Joe's Plumbing")
check("name d/b/a", c.normalize_name("XYZ Corp d/b/a Fast HVAC"), "Fast Hvac")
check("name multiple suffixes", c.normalize_name("Beta Co LLC"), "Beta")
check("name hyphen", c.normalize_name("JEAN-LUC heating"), "Jean-Luc Heating")

# address title-case + directional guard
check("addr titlecase", c.titlecase_address("123 MAIN ST STE 200"), "123 Main St Ste 200")
check("addr keeps directional NW", c.titlecase_address("123 MAIN ST NW"), "123 Main St NW")
check("addr directional SE", c.titlecase_address("50 2ND AVE SE"), "50 2nd Ave SE")
check("addr ordinal lowercased", c.titlecase_address("1ST STREET"), "1st Street")

# state / zip
check("state full name", c.normalize_state("Ohio"), "OH")
check("state abbr passthrough", c.normalize_state("oh"), "OH")
check("state new york", c.normalize_state("New York"), "NY")
check("zip 5", c.normalize_zip("44101-1234"), "44101")

# phone E.164
check("phone 10-digit", c.normalize_phone("(216) 555-1212"), "+12165551212")
check("phone 11-digit with 1", c.normalize_phone("1-216-555-1212"), "+12165551212")
check("phone invalid short", c.normalize_phone("555-1212"), None)
check("phone bad area code", c.normalize_phone("016-555-1212"), None)

# root domain
check("domain from url", c.root_domain("https://www.AcmePlumbing.com/contact"), "acmeplumbing.com")
check("domain from email", c.root_domain("joe@acmeplumbing.com"), "acmeplumbing.com")
check("domain social excluded", c.root_domain("https://facebook.com/acme"), None)
check("domain directory excluded", c.root_domain("yelp.com/biz/acme"), None)
check("domain multi-tld", c.root_domain("http://shop.acme.co.uk"), "acme.co.uk")
check("domain blank", c.root_domain(""), None)

# email + tags
check("email normalize", c.normalize_email("  Joe@Acme.COM "), "joe@acme.com")
check("email invalid", c.normalize_email("not-an-email"), None)
check("generic inbox", c.is_generic_inbox("info@acme.com"), True)
check("non-generic inbox", c.is_generic_inbox("joe@acme.com"), False)
check("free mail by email", c.is_free_mail("joe@gmail.com", {"gmail.com"}), True)
check("free mail by domain", c.is_free_mail("gmail.com", {"gmail.com"}), True)
check("not free mail", c.is_free_mail("joe@acme.com", {"gmail.com"}), False)

# industry mapping
inds = {"Plumbing HVAC", "Roofing"}
sic = {"PLUMBING HEATING & AIR CONDITIONING": "Plumbing HVAC"}
check("industry exact", c.map_industry("Roofing", inds, sic), "Roofing")
check("industry case-insensitive", c.map_industry("plumbing hvac", inds, sic), "Plumbing HVAC")
check("industry via sic", c.map_industry("Plumbing Heating & Air Conditioning", inds, sic), "Plumbing HVAC")
check("industry unmapped", c.map_industry("Underwater Basket Weaving", inds, sic), None)

# website discovery pick
check("pick first real", c.pick_website(["https://facebook.com/x", "https://acme.com"]), "https://acme.com")
check("pick skips all social", c.pick_website(["https://facebook.com/x", "yelp.com/biz/x"]), None)
check("pick source url first", c.pick_website(["https://acme.com", "https://other.com"]), "https://acme.com")
check("pick empty", c.pick_website([None, ""]), None)

# address check outcome
check("addr valid", c.classify_address(True, True), "valid")
check("addr undeliverable", c.classify_address(True, False), "undeliverable")
check("addr no match", c.classify_address(False, False), "no_match")

# final company address flag
F = c.company_address_flag
check("flag valid", F("1400 E 6th St", "78702", [("1400 E 6th St", "78702", "valid")]), None)
check("flag valid case/space", F("1400  e 6th st", "78702", [("1400 E 6th St", "78702-3304", "valid")]), None)
check("flag no match", F("9 Nowhere Rd", "78702", [("9 Nowhere Rd", "78702", "no_match")]), "no_match")
check("flag undeliverable", F("1 Main St", "78702", [("1 Main St", "78702", "undeliverable")]), "undeliverable")
check("flag missing street", F("", "78702", [("", "78702", None)]), "missing")
check("flag other member valid only", F("1 Main St", "78702", [("2 Oak St", "78702", "valid"), ("1 Main St", "78702", "no_match")]), "no_match")
check("flag any matching valid wins", F("1 Main St", "78702", [("1 Main St", "78702", "no_match"), ("1 Main St", "78702", "valid")]), None)
check("flag zip differs", F("1 Main St", "78701", [("1 Main St", "78702", "valid")]), "unchecked")
check("flag never checked", F("1 Main St", "78702", [("1 Main St", "78702", None)]), "unchecked")

# social and directory pages are never a company website
for raw, want in [
    ("https://youtube.com/@LandlordLLC", ""), ("https://www.youtube.com/c/x", ""), ("youtu.be/abc", ""),
    ("https://m.facebook.com/GuttersbyRoque/", ""), ("https://yelp.com/biz/x", ""), ("HTTPS://YouTube.com?x=1", ""),
    ("https://acme.com", "https://acme.com"), ("https://netflix.com", "https://netflix.com"),
    ("https://joes.wixsite.com/home", "https://joes.wixsite.com/home"),
    ("https://sites.google.com/view/joe", "https://sites.google.com/view/joe"), ("", ""), (None, ""),
]:
    check(f"company website {raw!r}", c.company_website(raw), want)
check("youtu.be has no domain", c.root_domain("https://youtu.be/abc"), None)

# PO boxes are never part of an address
for raw, want in [
    ("PO Box 34355", ""), ("P.O. Box 20084", ""), ("P O BOX 123", ""), ("P.O.Box 9", ""), ("POB 77", ""), ("PO B 12", ""),
    ("Post Office Box 5", ""), ("PO Drawer 7", ""), ("Box 12", ""), ("PO Box #A-12", ""), ("P.O. Box", ""),
    ("89 Curtis Drive P.o. Box 50", "89 Curtis Drive"), ("89 Curtis Dr, PO Box 50", "89 Curtis Dr"),
    ("PO Box 50, 89 Curtis Dr", "89 Curtis Dr"), ("PO Box 50 Station A", ""), ("One Plaza (PO Box 5)", "One Plaza"),
    ("123 Main St", "123 Main St"), ("12 Box Elder Rd", "12 Box Elder Rd"), ("Box Elder Rd", "Box Elder Rd"),
    ("RR 2 Box 45", "RR 2 Box 45"), ("40 Pobst Ave", "40 Pobst Ave"), ("7 Boxwood Ln", "7 Boxwood Ln"),
    ("100 Post Office Rd", "100 Post Office Rd"), ("5 Po Boy Ln", "5 Po Boy Ln"), ("", ""), (None, ""),
]:
    check(f"po box {raw!r}", c.strip_po_box(raw), want)

print(f"\n{passed} passed, {failed} failed")
sys.exit(0 if failed == 0 else 1)
