# UpfitOutreach — Punchlist

A running log of bugs, improvements, and features to tackle later. Nothing here
is scheduled — it's the backlog we pull from.

**How to use it:** add new items under the right section with the next ID; keep
each item short but with enough context to pick it up cold. Move finished items
to **Done** with the date.

Status: 🔲 open · 🚧 in progress · ✅ done
Priority: P1 (soon / before launch) · P2 (next) · P3 (nice-to-have)

---

## Infrastructure / ops

### INF-1 · Separate dev and production databases — 🔲 P1
Local dev (`.env.local`) and production (Vercel) currently point at the **same**
Neon database, so local `db:seed`, migrations, and test scripts mutate live data.
- Create a Neon **`development` branch** and point `.env.local` at it; keep the
  main branch for Vercel/production.
- Optionally wire the **Vercel ↔ Neon integration** to manage `DATABASE_URL` per
  environment (production / preview / development) and auto-branch for previews.
- Run migrations on the dev branch after creating it so it's a clean dev copy.
- Do this **before real distributors/reps onboard.**

---

## Features / enhancements

### F-1 · Company detail: service/market summary at top — 🔲 P2
On the rep Company Detail screen, add a **"Summary of service offering & market"**
field at the **top** of the record (a new `service_summary` text column, or reuse
`description`). _(Done 2026-11-29: the rep **Notes** field at the top; the
decision-maker list is now the structured **Contacts** section.)_

### F-4 · Contact type: Call vs Visit — 🔲 P2
Add a **contact-type field** on the interaction log to differentiate a phone
**call** from an in-person **visit**.
- (Schema: `interaction.channel` exists and is currently "call" — extend it or
  add a dedicated field; surface the choice in the log-outcome form.)

### F-5 · Manager rep-queue view & edit (larger) — 🔲 P3
Manager can log in, **see each rep's daily queue**, and **edit/reorder** it as
needed. Bigger piece: manager-side per-rep queue management UI + gateway methods
to view and adjust each rep's queue.
_(Re-requested 2026-12-16: manager sees each rep's outreach queue **for the day**
and can edit/update it as needed.)_

### F-6 · Manager view & edit of opportunities + loss reason — 🔲 P2
Managers need to **see, open, and edit opportunities**. Typical use: a manager
reviews open opportunities *with* a rep and updates them on the spot.
- Manager-side opportunities list (filterable by rep / status) that opens an
  opportunity for editing.
- Editable status: **open → closed won / closed lost**.
- New **reason for loss** field on `opportunity`, shown/required when status is
  closed lost (decide: free text vs. a fixed pick-list + "other").
- Manager edits go through the same gateway/authorization path as rep edits
  (scoped to the manager's distributor).

### F-7 · Unified login + rep portal, forgot password, bot protection — 🔲 P2
One **main login page** for everyone; after sign-in, route by role → **manager
portal** or **rep portal**.
- **Reps keep the email deep links**: emails still open straight into the account
  with no login. Logging in is *optional* for reps, not required.
- Managers can **create rep login credentials and send login details** by email
  (invite/set-password flow, like manager onboarding).
- ~~**Forgot password** flow (emailed reset link, expiring single-use token) for
  all roles.~~ _(Built 2026-12-22. Max 3 links per account per 15 minutes; per-IP
  limits and CAPTCHA are still open below.)_
- **CAPTCHA-style check + rate limiting / lockout on every sign-in entry point**
  (login, forgot password, set password) so we never take thousands of attempts.
  Supersedes the "login rate-limiting" bullet in **B-3**.
- Depends on **B-1** (email deliverability) for invites and resets.

### F-8 · Management dashboard: new metrics — 🚧 P2
Add new metrics to the manager dashboard. _In progress (Keith is defining the
metrics); details to follow._

---

## AI features

### AI-1 · AI API integration (foundation) — 🔲 P2
Stand up a server-side **AI API connection** we can reuse across features — the
prerequisite for everything else in this section. Use **Claude** (Anthropic API;
default to the latest model per project convention), key in an env var, a small
`lib/ai/` client wrapper with sane timeouts/error handling, and never expose the
key to the client. Build this **before** AI-2 / AI-3.

### AI-2 · Business-card scanner (AI) — 🔲 P2
A rep photographs a business card → AI extracts the contact fields (first/last,
email, phone, title) → prefills the **Add contact** form for review before saving.
Depends on **AI-1**. Reuses the existing company-resolution flow once the email is
extracted (email domain → fuzzy name → create). Needs image capture/upload.

### AI-3 · Talking-points builder (AI) — 🔲 P2
Generate suggested **talking points** for a company from what we know about it
(industry, fleet, notes) plus content from **their website**. Surfaced on the
company record for the rep before a call. Depends on **AI-1** (and benefits from
the company Notes + service-summary fields).

---

## Known issues flagged during build

### B-1 · Email deliverability (Resend) — 🔲 P1
Onboarding (manager set-password, rep sign-in) and the daily/summary emails send
via Resend. With the `onboarding@resend.dev` fallback / an unverified domain,
real recipients may not get mail (test mode only delivers to the Resend account
owner). **Verify a sending domain in Resend and set `EMAIL_FROM_ADDRESS`** to an
address on it.

### B-2 · Rep quick actions: Snooze + "Already Contacted" — 🔲 P2
Deferred during the rep-queue redesign. Add a **Snooze** action (defer a
follow-up/customer by the manager's snooze interval — needs a customer snooze
field) and an **"Already Contacted"** quick action; done-today tracking should
then count both.

### B-3 · Hardening — 🔲 P2
- **Offline idempotency:** add `client_event_id` to `interaction` so an offline
  double-submit can't double-count (logInteraction now advances the
  attempt/parking counter, so replays matter).
- **Automated isolation/authorization tests** — especially the manufacturer
  aggregate-only read model.
- **Login rate-limiting** on the auth entry points. _(Now covered by **F-7**.)_

### B-4 · Follow-up dates computed in UTC — 🔲 P3
The cadence engine (`addDaysISO`) computes dates in UTC while some display uses
local time, so a follow-up date can read one calendar day off near the UTC/local
boundary. Normalize to a single timezone (the distributor's) if it matters.

---

## Done

- **F-2 · Opportunity tracking** — ✅ 2026-11-29. Company-owned `opportunity`
  records (open/won/lost, amount, create/close dates); Opportunities section on the
  company record (recent 3 + paginated expand); a rep Opportunities queue on the
  dashboard. Lifecycle is derived from opportunities (open→out of Prospects queue,
  won→customer, all-closed-none-won→back to Prospects after a manager re-entry
  delay). **Quotes removed entirely**; manager/manufacturer metrics now use "won".
- **Contacts** — ✅ 2026-11-29. Company-owned `contact` records (multiple
  decision-makers), added from the company record or a standalone email-resolve
  flow; replaces the single decision-maker jsonb.
- **Import: domain-based dedupe + fuzzy review** — ✅ 2026-11-29. Companies dedupe
  on normalized website domain (external_id dropped); websiteless rows get a
  suggest-a-match review step before creating.
- **F-1 (part) · Company Notes field** — ✅ 2026-11-29. Rep-editable notes at the
  top of the company record (`company.notes`).
- **F-3 · Manager → rep messaging push** — ✅ 2026-11-30. Manager composes a
  time-bound message to the whole team (Manager → Messages tab); reps see
  dismissible, expandable bubbles at the top of the home queue and company record.
  Tables `manager_message` + `manager_message_dismissal`.
