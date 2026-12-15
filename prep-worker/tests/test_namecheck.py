"""Pure unit tests for worker.namecheck. Run: python3 -m tests.test_namecheck"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from worker import namecheck as nc  # noqa: E402

passed = 0
failed = 0


def check(name, got, want):
    global passed, failed
    if got == want:
        passed += 1
    else:
        failed += 1
        print(f"FAIL: {name}\n   got:  {got!r}\n   want: {want!r}")


G = nc.DEFAULT_GENERIC_WORDS
AB = {"bros": "brothers", "elec": "electric", "mech": "mechanical", "htg": "heating", "plmg": "plumbing"}

# ── site name extraction ─────────────────────────────────────────────────────
HTML = """<html><head>
<title>Acme Plumbing | Trusted Plumbers in Cleveland</title>
<meta property="og:site_name" content="Acme Plumbing Co">
<script type="application/ld+json">{"@type":"LocalBusiness","name":"Acme Plumbing"}</script>
</head><body>
<header><img src="/acme-logo.png" alt="Acme Plumbing logo"></header>
<h1>Welcome</h1>
<footer>© 2024 Acme Plumbing Co</footer>
</body></html>"""

names = nc.extract_site_names(HTML)
lower = [n.lower() for n in names]
check("schema name", "acme plumbing" in lower, True)
check("og site name", "acme plumbing co" in lower, True)
check("title first segment", "acme plumbing" in lower, True)
check("logo alt", any("acme plumbing logo" == n for n in lower), True)
check("h1 welcome dropped", "welcome" not in lower, True)
check("copyright captured", any("acme plumbing" in n for n in lower), True)

# ── scoring + bands ──────────────────────────────────────────────────────────
# exact after cleanup
s, d = nc.score_names("Acme Plumbing LLC", "Acme Plumbing", AB, G)
check("exact score", s, 1.0)
check("exact band", nc.name_band(s, d, False), "pass")

# distinctive containment (PRD example) -> >=0.9 pass
s, d = nc.score_names("ABC Mechanical", "ABC Heating & Cooling", AB, G)
check("distinctive containment >=0.9", s >= 0.9, True)
check("distinctive match flag", d, True)
check("containment band pass", nc.name_band(s, d, False), "pass")

# abbreviation expansion: Bros -> Brothers
s, _ = nc.score_names("Smith Bros Plumbing", "Smith Brothers Plumbing", AB, G)
check("abbrev expand match", s >= 0.9, True)

# partial distinctive overlap -> AI band (0.60-0.89) without signal
s, d = nc.score_names("Acme Deluxe", "Acme Premier", AB, G)
check("partial overlap in ai range", 0.6 <= s < 0.9, True)
check("partial overlap band ai", nc.name_band(s, d, False), "ai")
# same case but with a site signal and distinctive match -> pass
check("distinctive + signal -> pass", nc.name_band(s, d, True), "pass")

# no overlap -> fail
s, d = nc.score_names("Acme Plumbing", "Zebra Corp", AB, G)
check("no overlap score low", s < 0.6, True)
check("no overlap not distinctive", d, False)
check("no overlap band fail", nc.name_band(s, d, False), "fail")

# generic-only names have no distinctive tokens
s, d = nc.score_names("Heating Services", "Cooling Services", AB, G)
check("generic-only not distinctive", d, False)

# initials (3 distinctive words -> 3-letter acronym)
s, _ = nc.score_names("ABC", "Able Baker Chen", AB, G)
check("initials match boosts", s >= 0.7, True)

# truncation flag
check("truncated exactly 30", nc.is_truncated("CARLYSLE ENGINEERING AND MACH"[:30].ljust(30, "X")[:30]), True)
check("not truncated short", nc.is_truncated("Acme Plumbing"), False)

# best_name_match picks the strongest site name
score, dmatch, matched = nc.best_name_match("Acme Plumbing", ["Zebra Co", "Acme Plumbing"], AB, G)
check("best match score", score, 1.0)
check("best match name", matched, "Acme Plumbing")

print(f"\n{passed} passed, {failed} failed")
sys.exit(0 if failed == 0 else 1)
