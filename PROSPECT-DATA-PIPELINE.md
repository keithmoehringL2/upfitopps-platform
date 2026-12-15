# Prospect Data Pipeline — design & build-out

How raw company data from three sources becomes one clean, reliable record set
inside UpfitOutreach. This is the spec we build the ingestion/consolidation
solution against. It mirrors the hand-drawn flow but makes the hard parts
(matching, conflict resolution, AI spend, manual review) concrete.

> **Note on field names:** the VIO (Adrian Steele) column names used below —
> `program_code`, `total_vehicles`, `model_mix`, `priority_score`, etc. — are
> **illustrative placeholders**, not the confirmed VIO schema. Lock the real
> field list and markers against an actual Adrian Steele feed before building;
> the authority/merge logic holds regardless of the exact column names.

Status legend for steps: 🤖 deterministic/automated · 🧠 AI · 🙋 manual review

---

## 0. The one reframe that makes the rest work

The diagram reads as "merge Local Search **into** VIO, then merge VIO **into**
Owned." That sequencing is fine as a processing order, but it hides the thing
that actually determines quality: **authority is per-field, not per-dataset.**

No single source is "the winner." Each source is authoritative for *some*
fields and a guess for others:

- **Owned** is the truth for *relationship* (customer vs lead, who owns the account).
- **VIO (Adrian Steele)** is the truth for *fleet* (vehicle counts, model mix, the AS program tag).
- **Google** is the truth for *location/identity* (place_id, lat/long, canonical address, hours).

So the merge isn't "keep the base record and let the other fill blanks." It's:
for each field on the resolved company, **pick the value from whichever source
is authoritative for that field**, and keep the losers as provenance rather than
throwing them away. Two consequences shape the whole build:

1. **Every field carries provenance** — `{value, source, source_date, confidence}`.
   This is the backbone. It makes reconciliation decidable, lets a rep see "we
   also have this other phone," and lets us re-run the pipeline without clobbering
   good data.
2. **The pipeline must be re-runnable (idempotent).** New VIO drops and new
   Google pulls will arrive forever. Running the pipeline again must *update*
   existing companies by their resolved key, never create a second copy and
   never overwrite an enriched/verified value with a staler one.

Everything below falls out of those two ideas.

---

## 1. Pipeline stages (redrawn)

Six stages with hard boundaries. Each stage writes to its own table/layer so a
failure or a bad batch can be re-run without poisoning the clean set.

```
INGEST → NORMALIZE → RESOLVE (match) → MERGE (field precedence) → ENRICH (gated AI) → LOAD
 raw        staging      match graph        golden record            golden+            UpfitOutreach
```

| Stage | What happens | Cost |
|---|---|---|
| **1 Ingest** | Land each source as-is in a `raw_*` table with a batch id + ingest timestamp. Never mutate raw. | 🤖 free |
| **2 Normalize** | The shared "format & clean algo." Map to the common column set; standardize address/phone/name/domain; derive blocking keys. Per-source markers populated here (fleet insights, AS tag, place_id). | 🤖 free |
| **3 Resolve** | The matching algorithm. Group records that are the same real company across sources into one `entity_id`. Emit a confidence per link. | 🤖 free + 🙋 review band |
| **4 Merge** | Collapse each entity's members into one golden record using the field-authority table. Keep losing values as provenance. Apply the status ladder. | 🤖 free + 🙋 conflict band |
| **5 Enrich** | Only now spend money: Places lookups for geo gaps, one website scrape + one AI extraction per company, **gated** by priority and gaps. | 🧠 paid + 🙋 ambiguity band |
| **6 Load** | Upsert into UpfitOutreach by `entity_id`. Status never downgrades. Enriched/verified fields never overwritten by staler imports. | 🤖 free |

Key ordering rule the diagram gets slightly wrong: **dedupe/merge happens
before enrichment.** You never want to pay AI to scrape two records that are the
same company. Matching is free; scraping is not.

---

## 2. Stage 2 — Normalize (the shared clean algo)

This runs identically on all three sources so that matching has consistent
inputs. Define it once, version it, apply everywhere.

- **Company name:** lowercase; strip legal suffixes (`LLC`, `Inc`, `Co`, `&`→`and`);
  collapse whitespace/punctuation → `name_key`. Keep the original display name.
- **Domain:** strip `http(s)://`, `www`, trailing slash, lowercase → `domain_key`.
  Drop obvious non-company domains (facebook.com, wix host pages, etc.).
- **Phone:** digits only, E.164 → `phone_key`.
- **Address:** USPS-style standardization (St/Street, Ste/Suite); split into
  components; `zip5`. (A real geocode happens later in Enrich — here it's just
  string standardization so blocking works.)
- **Blocking keys** (what we group on in Stage 3): `domain_key`, `phone_key`,
  `name_key + zip5`, `name_key + state`.

Output of this stage is a `staging` row per source record with both the cleaned
fields and the raw originals retained.

---

## 3. Stage 3 — Resolve (the matching algorithm & confidence)

This is the empty box in your diagram and it is the whole ballgame. Get it wrong
two ways:

- **False negative** (miss a match) → duplicate companies; reps double-call; VIO
  fleet data and owned status end up on different records.
- **False positive** (wrong merge) → two real companies fused; wrong fleet on
  the wrong company; corrupts a customer record. **This is the worse failure** —
  it's silent and it pollutes the clean set.

Because false positives are worse, the matcher is **conservative**: when unsure,
it does *not* merge — it routes to a human.

### 3a. Blocking (cheap candidate generation)
Only compare records that share at least one blocking key (domain, phone,
name+zip, name+state). This keeps it from being an N² comparison.

### 3b. Match features (per candidate pair)
Score each pair on:

- Exact `domain_key` match → very strong signal.
- `phone_key` match → strong.
- Name similarity (token-set / Jaro-Winkler on `name_key`) → medium.
- Address proximity (same zip + fuzzy street, or geo distance once geocoded) → medium.
- Same state → weak tiebreaker.

### 3c. Decision bands
Combine into a 0–1 score and split into three bands. **Tune the cutoffs on a
labeled sample** (take ~200 pairs, hand-label match/no-match, set thresholds so
the auto bands hit your error tolerance):

| Band | Score | Action |
|---|---|---|
| **Auto-match** 🤖 | high (e.g. domain match, or phone + strong name) | Link into the entity automatically |
| **Review** 🙋 | middle | Land in the **match review queue**; a human decides merge / not |
| **No-match** 🤖 | low | Treat as separate; if it has no entity yet, it becomes a new company |

Rules of thumb that keep false positives near zero:
- **Domain match = auto-merge** (companies rarely share a real domain).
- **Name-only match (no shared domain/phone/address) is never auto-merge** —
  "Apex Glass" in Phoenix vs "Apex Glass" in Dallas are different companies.
- Conflicting strong keys (same name, *different* verified domains) → review, not merge.

### 3d. Output
A match graph: each staging record gets an `entity_id`. One entity = one real
company = one future UpfitOutreach record.

---

## 4. Stage 4 — Merge (field precedence + conflict rules)

Collapse each entity's member records into one golden record. For each field,
take the value from the authoritative source; stash the rest as provenance.

### 4a. Field authority table

| Field(s) | Authority (highest → lowest) | Notes |
|---|---|---|
| `type` (customer / lead / prospect) | **Owned** only | Immutable ladder — see 4b. Never set by VIO/Google. |
| account `owner` / rep assignment | **Owned** only | VIO/Google never reassign. |
| `total_vehicles`, `truck/van_count`, `model_mix`, fleet insights | **VIO** only | Google/Owned never overwrite fleet. |
| VIO program/batch code & "Adrian Steele" marker | **VIO** only | Source marker; sticky, never cleared by a later merge. (Exact field TBD from the real feed.) |
| `place_id`, `lat/long` | **Google** only | Geocode authority. |
| `address`, `city`, `state`, `zip` | **Google** (verified) → VIO → Owned | Google wins *only after* a successful Places match; else most-recently-verified. |
| `website` / domain | most-recently-**verified** | Verify by resolving the domain in Enrich; a 200 beats an unverified guess. |
| `phone` | most-recently-**verified** | Keep alternates as provenance. |
| `vio_industry` / industry | **VIO** → Google | Google industry is a cross-check, not an override. |
| `priority_score` | **VIO/computed** | Recompute downstream if inputs change. |
| company display `name` | **Owned** → Google (canonical) → VIO | Keep a canonical/legal name from Google as a secondary field. |

When the authoritative source is empty, fall to the next source **for a value**,
but record that it was a fallback (lower confidence).

### 4b. The status ladder (your "always a customer" rule, formalized)

Relationship status only ever moves **up**, never down. Merge takes the MAX:

```
Customer  >  Active Opportunity  >  Lead  >  VIO Prospect  >  Cold / Unknown
```

A record that arrives via VIO or Google can *promote* an unknown company to
"VIO Prospect," but it can **never** demote a company that Owned marks as
"Customer." Encode this as a monotonic rank; the merge and the Stage-6 upsert
both enforce it. This is a hard invariant, not a preference — put it in a test.

### 4c. Conflict rules ("inconsistent data processing" clouds)

Per field type, deterministic:

- **Geocodable (address):** resolve both candidates through Places; the one that
  returns a confident match wins. If both resolve to the *same* place_id →
  identical, no conflict. If different place_id → **the company may have moved or
  it's actually two locations** → flag for review, don't silently pick.
- **Phone / email:** keep the most-recently-verified as primary; retain others
  as `alternate_*` with provenance. Don't delete. A rep seeing two phones is
  better than us guessing wrong and hiding the right one.
- **Fleet numbers:** VIO is sole authority; never averaged or combined with a guess.
- **Name:** prefer Owned display name; store Google's canonical name alongside.

### 4d. Contacts (people) — append, don't overwrite

Contacts are sub-records of the company (per the company-centric model). People
are not a single-valued field, so the merge logic is different from company
fields:

- Match contacts **within** a resolved company by email (strong), then
  name+title (medium).
- On match: reconcile fields like a company field (verified-recency wins, keep
  provenance).
- On no-match: **add as an additional contact** — do not overwrite an existing
  person. A company legitimately has many decision-makers.
- Only route to review when two contacts *conflict* strongly (same email,
  different person) — rare, and usually a data-entry error worth a human look.

This directly answers "how to handle contact disagreements": field-level for the
same person, append for different people, review only on true conflict — and it
happens at merge time, continuously on every re-run.

---

## 5. Stage 5 — Enrich without burning AI credits

Principle: **do everything free first, spend money last, and spend it once.**
By the time we reach Enrich the set is already deduped and prioritized, so we
never pay to process a duplicate.

### 5a. The spend gate
Only enrich a company when **all** hold:
1. It survived matching as a real, deduped entity.
2. It clears a **priority gate** (e.g. `priority_score ≥ threshold`, or it's a
   customer/active account) — don't scrape the long tail you won't work.
3. There's an actual **gap or staleness** to fill (missing geo, missing
   contacts, data older than N days). No gap → no spend.

### 5b. Cheap before expensive, cached, single-pass
- **Geo first (Places API, cheap):** fill `place_id`/`lat/long`/canonical
  address for records missing them. This also doubles as address verification.
- **One website fetch per unique `domain_key`.** Cache the raw HTML/text keyed by
  domain so two companies sharing nothing still each fetch once, and a re-run
  within the freshness window refetches nothing.
- **One AI extraction pass per company**, not five. A single structured call
  returns *everything* we want from the site at once — service summary, current
  decision-makers, confirmation of industry/fleet-relevant signals, talking
  points (feeds AI-3). Don't make separate calls for separate fields.
- **Batch** the AI calls and record token cost per batch so spend is observable.

### 5c. Minimum pulls (answers "what's the minimum to combine records")
To *combine* records you need **zero** AI — matching and merging are pure string
/ deterministic work. AI is only for **enrichment of the survivors**. Minimum
paid pulls per kept company:
- ≤1 Places lookup (only if geo missing),
- ≤1 website fetch (only if domain present and stale/missing data),
- ≤1 AI extraction pass (only if the fetch returned usable content).

Everything else is free. That's the credit-discipline answer: dedupe for free,
pay once per survivor, cache by domain, gate by priority.

### 5d. Founder vs. current operator (prompt design)

Websites' "Our Story / About" pages lionize founders who may be retired, sold
out, or deceased. We want **who runs it now.** The extraction prompt must:

- Ask specifically for *current* leadership/decision-makers (owner, president,
  GM, fleet/operations manager), **not** historical founders.
- Require **evidence of current activity** for each person: present-tense
  language, a recent date, a current-team/leadership page, a recent
  copyright/news item — and return the **supporting quote + URL**.
- Return a **role + confidence + an `is_historical_founder` flag.** Anyone who
  only appears in founding-story/history context gets flagged historical and is
  **not** promoted to a primary contact.
- When current leadership can't be confirmed, return "unknown — needs
  verification" rather than guessing. Low-confidence/ambiguous → 🙋 review queue,
  not auto-saved as a contact.
- (Optional cross-check later: LinkedIn "current" title or state business
  registration agent — stronger signals of *present* control than a website.)

Draft extraction contract (store as the real prompt/schema when AI-1 lands):

> From the provided website text, identify people who **currently** run this
> business (owner, president, GM, operations/fleet manager). For each: name,
> title, and a short quote with its source URL showing they are *currently*
> active. Exclude founders who appear only in company-history/"our story"
> context unless there is explicit evidence they still hold a current role; mark
> those `is_historical_founder: true`. If you cannot confirm anyone is current,
> say so. Return strict JSON; never invent a name, title, email, or phone.

---

## 6. Provenance & re-runnability (the backbone)

- **Every golden field stores** `{value, source, source_batch, source_date,
  confidence, verified_at?}`. Losing candidates are retained, not discarded.
- **Upsert by `entity_id`** at load. Re-running the whole pipeline updates
  companies in place; it does not create second copies.
- **Freshness guard:** an import never overwrites a value that is *newer* or
  *verified* with one that's older/unverified. Staler VIO drop can add fleet
  deltas but can't stomp a rep-verified phone.
- **Status guard:** the monotonic ladder (4b) is enforced at load, not just at merge.
- **Full audit:** keep the match decisions and merge choices so any bad auto-merge
  can be found and reversed, and so a sampled QA (see 7) has something to check.

---

## 7. Manual processing — the queues, defined

Some of this *should* be manual; the goal is to make the manual surface small,
well-defined, and low-SLA rather than ad-hoc. Five queues:

| # | Queue | Trigger | Reviewer sees | Decides | Target SLA |
|---|---|---|---|---|---|
| M1 | **Match review** | Stage-3 middle band | The two candidate records side by side + the match signals | Merge / Not / "it's two locations" | before load |
| M2 | **Field conflict** | Stage-4 strong conflict (e.g. 2 verified domains, different place_ids) | Conflicting values + provenance | Which value is primary | before load |
| M3 | **Enrichment ambiguity** | Stage-5 low-confidence founder/operator or industry | AI output + source quotes | Confirm / correct / reject contact | before contact is saved as primary |
| M4 | **Auto-merge QA (sample)** | Ongoing — sample ~N% of auto-merges | A random auto-merged entity | Confirm or flag a systematic error | weekly |
| M5 | **Industry/column mapping exceptions** | Stage-2, a value that doesn't map | The unmapped value | Map it / add a rule | per batch |

Design rules for the manual surface:
- It's a **work queue in the app**, not a spreadsheet — same provenance view the
  reps get, one decision per item, keyboard-fast.
- **Default action is the safe one:** unresolved M1/M2 items stay *unmerged and
  separate* (the reversible state), never auto-merged on a timeout.
- Each manual decision is **captured as a rule candidate** where possible (an M5
  mapping, an M1 "these name patterns are distinct") so the queue shrinks over
  time instead of repeating.
- M4 exists because auto-merge is the one place a silent error compounds —
  sampling catches a bad threshold before it corrupts hundreds of records.

---

## 8. The open questions, answered directly

**Q1 — Contact info disagreements & when reconciliation happens.**
Reconcile *per field* for the same person (most-recently-verified wins, keep the
loser as a labeled alternate with provenance — never delete). Different people →
**append** as additional contacts, don't overwrite. Only true conflicts (same
email, different person) go to the M2/M3 review queue. Reconciliation runs at
**merge time, on every pipeline run**, not as a separate later pass.

**Q2 — Minimum pulls to combine without wasting AI credits.**
Combining needs **no AI at all** — matching and merging are deterministic and
free. Dedupe first, then spend **at most one Places lookup, one website fetch,
and one AI extraction pass per surviving company**, each gated by priority and
by whether there's an actual gap, and cached by domain so nothing is fetched
twice. AI is for enriching survivors, never for matching.

**Q3 — Uncertain company records.**
Three-band matcher: auto-merge only on strong keys (domain/phone), auto-separate
on weak, and a **review queue for the uncertain middle**. Uncertain records are
**quarantined, not guessed** — the default is "keep separate" (reversible)
rather than "merge" (corrupting). A sampled QA queue watches the auto-merges for
drift.

**Q4 — Founder vs. current operator prompts.**
Prompt for *current* decision-makers only; require evidence of present activity
(recent dates, present tense, current-team page) with a supporting quote + URL;
return role + confidence + an `is_historical_founder` flag; flag founders-only
people as historical and never auto-promote them to primary contacts; route
low-confidence to review; forbid inventing contact details. Optional LinkedIn /
registration cross-check for stronger "current control" signal.

---

## 9. Build order (what to do first)

1. **Common schema + normalize algo + provenance columns** — nothing works
   without the shared clean step and `{value, source, date, confidence}` on every
   field. (Enables matching and everything after.)
2. **Matcher with the three bands + the match review queue (M1).** Tune
   thresholds on a hand-labeled sample. This is the quality fulcrum — get it
   right before anything downstream.
3. **Field-precedence merge + status ladder (as a tested invariant) + M2.**
4. **Idempotent upsert into UpfitOutreach** by `entity_id`, with the freshness
   and status guards. At this point you have a clean, re-runnable, *unenriched*
   set — already useful to reps.
5. **Enrichment, gated** — Places geo, then (after **AI-1** foundation lands)
   the cached single-pass website extraction with the founder/operator prompt +
   M3. This is last because it's the only paid part and it depends on AI-1.
6. **QA sampling (M4)** and the mapping-exception queue (M5) run continuously.

Steps 1–4 are pure engineering and deliver a working deduped set with zero AI
spend. Only step 5 needs AI-1 and costs credits — which is exactly the
credit-discipline you were asking about.
