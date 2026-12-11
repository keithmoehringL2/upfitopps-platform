# Phase 1 pilot — runbook, vendor choice, thresholds

The pilot runs the local search processor on **one real distributor territory**,
uses it to **choose the address-check vendor and the record-linkage library**, and
**tunes the starting thresholds**. Everything in the pipeline already runs offline
against the stub adapters; the pilot swaps in the real vendors and real data.

Phase-1 exit criteria (PRD): *a local-search-only file for one distributor imported
with zero preview errors; address vendor and linkage library chosen; first test
cases passing.* The first test cases are automated in
`prep-worker/tests/test_pilot_cases.py` (franchise locations stay separate, a moved
company goes to review, a no-website business still imports, a cut-off VIO name is
flagged) and run with the rest of the suite.

## 1. What needs real credentials (hand-off)

These are the only steps that can't be done offline — they need the operator's own
keys and a real territory. Set the keys in the **worker's** environment (Render in
prod; a local shell for a trial run) — never commit them.

| Variable | For | Notes |
| --- | --- | --- |
| `PREP_DATABASE_URL` | the prep DB | already set for dev |
| `GOOGLE_PLACES_API_KEY` | LS discovery (SH-8) | Places API (New, v1) enabled |
| `ANTHROPIC_API_KEY` | name check + contacts (SH-7/9) | model via `PREP_AI_MODEL` / `PREP_AI_MODEL_STRONG` |
| `SMARTY_AUTH_ID` + `SMARTY_AUTH_TOKEN` | address check (SH-3) | or the chosen vendor's keys |

Select the real adapters (default is `stub` for every one):

```bash
export PREP_ADDRESS_ADAPTER=smarty       # smarty | stub
export PREP_PLACES_ADAPTER=google        # google | stub
export PREP_AI_ADAPTER=anthropic         # anthropic | stub
export PREP_WEBSITE_ADAPTER=httpx        # httpx | stub
export PREP_WEBSITE_RENDERER=playwright  # playwright | stub (JS-heavy sites)
```

## 2. Run the pilot

1. In the admin portal → **Data prep → Local search**, pick the distributor, the
   industries, and the territory (center + radius). Review the search list.
2. Start the run (enqueues a `local_search` job). Run the worker:
   `python -m worker` with the env above. It discovers, verifies, crawls, extracts
   contacts, checks addresses, assembles companies, and writes an export batch.
3. **Data prep → Export** shows the run dashboard (records by state, open review
   items, search coverage, stage timings). **Data prep → Review** has the queues.
4. Work the review items (M1 possible-duplicates, M4 identity/name, M5 contact
   spot-check). Then preview + **export** the ready records → `companies.csv` +
   `contacts.csv`.
5. Upload the file through the **platform importer preview**. The exit bar is
   **zero preview errors**.

## 3. Choose the address vendor (SH-3)

Trial Smarty, Melissa and Loqate on the same ~200-address sample from the pilot
territory and compare:

- **Match + standardization rate** — how many addresses come back
  USPS-standardized and deliverable (DPV).
- **RDI** — residential-vs-commercial coverage (feeds the priority signal).
- **Multi-unit** — correct unit handling (feeds the matcher's address key).
- **Right to store** results (contract), **price** per lookup, and rate limits.

Record the pick and why. Switching is one env var (`PREP_ADDRESS_ADAPTER`) plus,
for a vendor that isn't Smarty, a small adapter class next to
`worker/adapters/address.py`.

## 4. Choose the record-linkage library (merger, MG-2)

The within-source matcher (SH-10) is our own MG-3 scorer and stays. The *merger*
(Phase 3) matches across sources with a library chosen now so Phase 3 can use it:

- **Splink** — scalable probabilistic linkage, good for large cross-source joins.
- **Zingg** — ML entity resolution, heavier setup.
- **dedupe** — simple, active-learning, good for smaller sets.

Judge on the pilot's cross-source recall/precision against hand-labeled pairs, setup
cost, and fit with the MG-3 signals. Record the pick; it plugs in behind the same
clustering interface.

## 5. Tune the thresholds

Starting values live in `lib/db/prep-seed.ts` (`SETTINGS_DEFAULTS`) and are seeded as
a settings **version** — each company records the version it ran under (ST-1/ST-2),
so re-tuning never rewrites past runs. Starting points (PRD appendix B/C/F):

- **Match bands** (0–100): auto-merge ≥ 80 with an exact key, review 50–79.
- **Name-check bands** (0–1): pass ≥ 0.90, AI 0.60–0.89, fail < 0.60.
- **Rescan interval**: 365 days. **Cell radius**: 3000 m. **Coverage rounds**: 3.
- **Priority signals**: website fresh < 12 mo, 3+ team, 5+ services, 3+ areas, 20+ reviews.
- **Distance**: +10 within 150 m, −20 beyond 25 km.

After the pilot, adjust the values, bump the version with
`npm run db:seed:prep -- --force`, and compare the review-queue volume and the
false-merge / missed-merge counts on the labeled pairs. (The worker reads the
rescan interval from the version; wiring the match + name-check bands to read from
the version too, instead of the mirrored constants in `matching.py` / `namecheck.py`,
is a small follow-up.)

## 6. Acceptance checklist

- [ ] LS run on a real territory → `companies.csv` + `contacts.csv`
- [ ] Platform importer preview shows **0 errors**
- [ ] Commit creates the companies + contacts; two franchise locations sharing a
      domain stay **separate**; a website-less business imports; a name/domain
      collision yields "Name + City" on **both** records (platform importer)
- [ ] Address vendor chosen + recorded
- [ ] Record-linkage library chosen + recorded
- [ ] `prep-worker/tests/test_pilot_cases.py` passing (CI runs the whole suite)
- [ ] Starting thresholds reviewed; version bumped if changed
