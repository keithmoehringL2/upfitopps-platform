# UpfitOutreach (Upfit Opps) — platform overview

A context primer on what the platform is, who uses it, and how it works.
Written to be dropped into a project as background for working through larger
process and data decisions.

> **Naming:** the product is "Upfit Opps" in the PRD and codebase (domain
> `upfitopps.com`, app `upfitopps-platform`); "UpfitOutreach" is used
> interchangeably in internal notes. Same product.

> **Data prep pipeline:** where this overview conflicts with
> [`PRD-data-prep.md`](./PRD-data-prep.md) — the import identity key, the
> lifecycle statuses on import, industry subcategories, fleet mix, legal names —
> the PRD is current and wins. Its "Platform changes required" section lists
> what changes on the platform side.

---

## 1. What it is (and isn't)

UpfitOutreach is an **L2 Digital–owned, white-label, multi-tenant sales
execution and accountability app for commercial vehicle distributors.** L2
prepares company-level market data *outside* the product and uploads
ready-to-use CSVs; the platform then displays that data, assigns accountable
owners, serves prioritized outreach queues, captures documented call outcomes,
reminds reps to touch existing customers, and reports results to distributors
and to the manufacturers who supplied the source leads.

**The value proposition:**
- **For the distributor:** less prospect research and decision fatigue; more
  consistent relationship-building and follow-up. Reps are told who to call
  next and in what order, and every outcome is logged.
- **For the manufacturer** (initial: Adrian Steel): regional visibility into how
  their supplied VIO lead cohorts are being worked — outreach, decision-makers
  reached, opportunities, and quoted companies — *without* seeing the
  distributor's private customer data or financials.

**It is explicitly NOT** a CRM, a data-enrichment engine, a quoting system, or a
sales-management agency. The MVP does **no** web scraping, VIO consolidation, AI
validation, score calculation, CRM/ERP integration, marketing campaigns, or
opportunity-stage management. Those either happen outside the product (data prep)
or are out of scope.

This boundary is the single most important thing to hold onto: **the platform
consumes a clean CSV; it does not produce one.** (See §9 for how that connects
to the data-prep pipeline.)

---

## 2. Who uses it — five roles

| Role | Scope | What they do |
|---|---|---|
| **L2 Administrator** | All manufacturers + distributors | Create/configure distributor accounts & subdomains, branding, managers/reps; **run CSV imports/updates**; manage manufacturer programs and assignments; access any area. The only internal setup interface. |
| **Distributor Manager** | One distributor | Username/password login. Manage reps & daily targets; own the company repository (search/filter/bulk assign ownership); set outreach cadences & email schedule; record opportunities/quote counts; view funnel & rep reports. |
| **Sales Rep** (inside or outside — same role) | One distributor | **Passwordless**, email-verified access. See/search *all* the distributor's companies, work a personal prioritized queue, log call outcomes, confirm a primary decision-maker, flag opportunities, record quote counts. Cannot manage users, settings, or ownership. |
| **Manufacturer Regional Rep** | Only assigned distributor↔program pairs | Aggregate + per-distributor reports, **restricted to their VIO cohort**. No private distributor records or financials. |
| **Manufacturer Leadership** | All programs/distributors for their own manufacturer | Same two report screens, broader scope — still only that manufacturer's program data. |

No separate inside-sales-manager role in MVP. Manufacturer assignments are to a
**distributor–manufacturer program relationship**, never the distributor
globally.

---

## 3. The data lifecycle (outside → in)

```
OUTSIDE the platform (L2 service, manual + AI)        INSIDE the platform (the product)
──────────────────────────────────────────────       ──────────────────────────────────────
VIO vehicle records ─┐                                 L2 Admin picks distributor, uploads CSV
owned CRM/CSV data ──┼─► consolidate to unique          → maps/validates columns
Google local search ─┘   companies + fleet aggregates,  → previews add/update counts + errors
                         research contacts, AI + human   → commits import (audited, rollbackable)
                         exception review, priority            │
                         score, normalized CSV  ──────────────►│  companies land in the repository
                                                                ▼
                                            manager assigns owners → reps work queues → outcomes logged → reports
```

**Import mechanics (in-product):**
- Upsert keyed on a **stable distributor-scoped identity** (the normalized root
  domain of the website is the current dedupe key); **ambiguous matches are
  rejected for correction**, never silently merged.
- Preview flags missing required fields, invalid priority scores, unknown owner
  emails, bad ZIPs, duplicate IDs, conflicting source/program metadata.
- Every import is a **batch** with per-company before-state saved, so a committed
  import can be **rolled back**.
- **Re-imports protect local work:** owner, confirmed decision-maker, activities,
  opportunities, quote history, suppression state, follow-up dates, and rep notes
  are *not* overwritten by a later CSV without an explicit authorized field-level
  override. (In the schema, rep `notes` is deliberately separate from the
  import-managed `description` for exactly this reason.)
- **Priority score** (~0–5, higher better) is imported, never calculated in-product.

---

## 4. The company record

The company is the hub of the model; contacts and opportunities are child
records of it (no standalone "contacts" or "deals" sections). Key fields:

- **Identity:** name, legal name, address/city/state/zip, website, root domain
  (dedupe key), phone, primary industry + subcategory (from VIO).
- **Fleet & priority:** total vehicles, truck/van counts, fleet mix, priority
  score (0–5) + optional one-line explanation.
- **Source attribution:** `source_program_id` — the VIO program a company came
  from. **Immutable after insert.** All manufacturer reporting scopes to this.
- **State & outreach:** lifecycle state (`cold` / `opp` / `customer`),
  suppression flag, owner, next-eligible/follow-up dates, touch interval, last
  touch, attempt counter, stable cold-queue position (`queued_at`).
- **People:** many **contacts** (name/title/email/phone, `is_decision_maker`
  per contact). Exactly **zero or one confirmed primary decision-maker** per
  company. AI-suggested candidates are informational and never count as verified.
- **Geocoding:** Google Place ID + lat/long, resolved during data prep so the
  ZIP map can drop pins without the app geocoding messy addresses.
- **Opportunities:** simple — three statuses (open/won/lost), no stages. `amount`
  is internal and **must never** appear in manufacturer reporting.

---

## 5. How outreach actually works (the engine)

### Ownership
- Import assigns an owner **only** when an explicit valid owner is given;
  otherwise the company stays **unassigned**. There are **no** ZIP/territory
  auto-assignments and no auto-claim.
- **Daily queues draw from assigned companies only.** Unassigned companies wait
  until a manager assigns them. Managers bulk assign/reassign/unassign from the
  repository; reassignment moves active follow-up/queue eligibility to the new
  owner while keeping full history.
- Any rep can open and log activity on a colleague-owned record; that does **not**
  change ownership.

### The cold queue (per rep, per day)
- Manager sets a **daily recommended count** per rep (e.g. 10 or 20) — a goal,
  **not a cap**. Reps can keep going via **Continue Prospecting**.
- Composition: **70% highest-priority eligible** (includes previously-contacted
  accounts now due) + **30% never-contacted**, ranked highest first. If one pool
  is short, fill from the other.
- The queue is a **stable ordered session** — a fresh import or a week away
  doesn't reshuffle unworked prospects (ordering is by `queued_at`, then priority).

### Eligibility (a company is callable when…)
assigned to the rep · cold-eligible status · not suppressed · due under its
outcome cadence or an explicit follow-up · no active opportunity · not already
completed this session.

### Outcomes → cadence (what happens when a rep logs a call)
Logging an outcome creates a timestamped activity and sets the next-eligible
date from the **manager-configured** cadence. Defaults from the rep mobile
prototype:

| Outcome | Default next-eligible |
|---|---|
| No Answer | 3 days |
| Left Voicemail | 5 days |
| Spoke to Gatekeeper | 7 days |
| Spoke to Decision-Maker | 14 days |
| "Not interested now" | 60 days (manager setting) |
| Wrong Number | no follow-up (drops out) |

- A rep can set an **explicit follow-up date** (chips: Tomorrow / 1 Week / 2
  Weeks, or a specific date) that **overrides** cadence and surfaces as a due
  reminder on/after that date — never silently deferred behind lower-priority calls.
- **Parking:** after a manager-set number of non-terminal attempts with no
  contact, the company parks (rests) instead of getting another follow-up; its
  queue position resets so re-entrants go to the back.
- **Skip** = don't record, don't count toward target, no ownership/suppression
  change. **Remove from Outreach** = keep company + history but exclude from
  prospecting until manually restored. **Do Not Contact** = persistent
  suppression, never reactivated by a refresh.
- Tapping **Call** alone is not outreach — only a logged outcome counts.

### Rep's day, concretely
A branded **daily email** (configured days/time) shows the goal, a short
prioritized starter list, direct company links, and "Open My Queue." Everything
happens on two mobile screens: the **Queue/Dashboard** (ranked cards, today's
attempts vs target, a ZIP-code prospect finder, optional leaderboard) and
**Company Detail** (all the info + the log-outcome controls + activity feed +
primary decision-maker + opportunity/quote actions, with a fixed Skip / Save &
Next bottom bar).

### Existing-customer touch-base
L2 imports current/past customers with a per-company touch-base interval. These
reminders appear **separately** from cold goals and don't count against the cold
target. A rep can log a normal outcome, hit **"Already Contacted"** to reset the
cadence, or **Snooze**. The platform is a **reminder safety net**, not an
authoritative call log — it shows "last recorded touch," never claims to know the
last actual conversation. **A customer is always a customer** — VIO/cold data
never downgrades a known customer's status.

---

## 6. Opportunities & quotes (intentionally minimal)

- A rep flags **Opportunity Identified** from Company Detail (optional note). No
  qualification threshold, manager approval, or stages. On save the company
  **exits routine cold outreach** (owner, source, history, follow-ups preserved).
- Any rep or manager can record/increment a **quote count** on any company, with
  date + actor audited. **No** price, amount, stage, or reconciliation.
- Reporting counts **unique companies** with ≥1 quote **separately** from total
  quote events. A quoted event does **not** imply a manufacturer's products sold.

---

## 7. Manufacturer reporting & the isolation model

This is the platform's defining constraint and the reason the data model is
shaped the way it is.

- Every manufacturer metric is computed **only** from companies source-attributed
  to that manufacturer's program (`source_program_id`) **and** outreach on them.
  Distributor-sourced customers and unrelated activity are **invisible** to the
  manufacturer.
- A VIO prospect that later becomes a customer **must not** widen manufacturer
  visibility into that now-customer relationship — which is exactly why
  `source_program_id` is **immutable** and status upgrades don't change it.
- Manufacturers get aggregates: cohort size, **Market Outreach Rate** (unique VIO
  companies with ≥1 attempt ÷ addressable cohort), decision-makers
  confirmed/reached, opportunities identified, companies quoted, conversion rates,
  time trends. **Never** private customer lists, unrelated leads, private notes,
  quote financials, revenue, or margins.
- **Isolation is enforced in server queries and exports, not just the UI.** The
  data-access gateway takes an auth context and injects the tenant predicate on
  every read (default-deny); manufacturer roles are refused company-record reads
  outright. Isolation tests prove a rep can't read another tenant and a
  manufacturer can't read company records.

All reported numbers reflect **what users recorded**, not carrier logs — so
reports always surface denominators, time filters, scope (cohort vs all), and
unique-companies-vs-events, and never infer market share.

---

## 8. Technical shape (brief)

- **Next.js 16 (App Router) + TypeScript**, React 19, deployed on Vercel.
- **Neon Postgres + Drizzle ORM.** Schema in `lib/db/schema.ts`; all reads go
  through a tenant-scoped **gateway** (`lib/db/gateway.ts`) — the only sanctioned
  read path.
- **Host-based multi-tenancy:** `proxy.ts` → `lib/tenancy/resolve.ts` maps the
  `Host` header. Apex = marketing + manager login; reserved subdomains
  (`admin`, `portal`) = those apps; anything else = a distributor tenant rendered
  under `app/t/[slug]` with brand colors applied at runtime. **Routing is not
  authorization** — every read re-checks the caller.
- **Auth:** managers = password (bcrypt); reps = passwordless, single-use email
  verification opening a ~30-day renewable device session (revocable by manager);
  manufacturer users = their own portal accounts, never inheriting distributor
  access.
- **Email** via Resend (daily rep emails, manager summaries, onboarding).
- Import batches, import changes, and an audit log back the rollback + audit
  requirements.

---

## 9. How this connects to the data-prep pipeline

The messy, high-judgment work — consolidating VIO vehicle records into unique
companies, merging in owned data and Google local search, resolving conflicts,
AI website enrichment, founder-vs-operator calls, priority scoring — all happens
**outside** this platform, in the L2 data service. Its output is the normalized
CSV this platform imports. That pipeline is specified in
[`PRD-data-prep.md`](./PRD-data-prep.md).

The clean handoff between the two: the pipeline must emit, per company, the
fields in §4 — crucially a **stable identity** for upsert, an **immutable
source/program code** for manufacturer attribution, a **0–5 priority score**, and
resolved **geocoding** — and must honor the invariant that a record's
relationship status and source attribution never regress once inside the
platform. Decisions about *how* the pipeline produces that CSV are where the
larger process questions live.

---

## 10. Current build status

Foundation is in place: multi-tenancy, host routing, the Phase-1 schema
(tenancy, users/sessions, companies, interactions, contacts, opportunities,
manager messages, import batches, audit log), and the isolation gateway + tests.

Known not-yet-done / in-flight items (from the punchlist): separate dev/prod
databases; the AI foundation (`lib/ai/`) and the AI features that depend on it
(business-card scanner, talking-points builder); verified email sending domain;
rep quick-actions (Snooze / Already-Contacted); hardening (offline idempotency,
authorization tests, login rate-limiting). The punchlist (`PUNCHLIST.md`) is the
live backlog.
