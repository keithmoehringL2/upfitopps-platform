# Standard output format — `companies.csv` + `contacts.csv`

> **Status: DRAFT for L2 review (Piece 1 / OF-1).** This is the review gate in
> CLAUDE.md: nothing else in the pipeline is built until this is approved. Every
> tool (client, local search, VIO, merger) emits these two files in exactly this
> format, so any file imports directly or feeds the merger.
>
> Source of truth: `docs/PRD-data-prep.md` (OF-1, SH-*, Appendix A). Column set
> derived from `IMPORT_FIELDS` in `lib/import/engine.ts` and the `company` /
> `contact` tables in `lib/db/schema.ts`, adjusted for the decisions logged in
> the plan file (2026-12-09/10).

## Conventions

- UTF-8 CSV, header row required, RFC-4180 quoting (the platform parser is
  `lib/import/csv.ts`).
- Empty cell = "no value" (not the string "null").
- Booleans: `true` / `false` (lowercase) or blank.
- One row per **company location** in `companies.csv`; one row per **person** in
  `contacts.csv`.
- Two kinds of columns:
  - **Platform columns** — read by the importer and written to the `company` /
    `contact` tables.
  - **Pipeline columns** — carried for the merger and audit; the platform
    importer ignores the ones it has no home for (flagged below).

---

## `companies.csv`

| Column | Req? | Platform / Pipeline | Type / values | Notes |
|---|---|---|---|---|
| `company_ref` | **required** | pipeline | string, unique in file | Per-file stable key. The link target for `contacts.csv`. Lets contacts attach to net-new companies that have no `company_id` yet. |
| `company_id` | optional | platform | UUID | Present only for records that already exist in the platform (platform export / resync). **Blank for net-new.** Phase 3 uses it as the match key; Phase 1 importer ignores it. |
| `company_name` | **required** | platform | string | Display name. For a name/domain collision across distinct locations, the pipeline appends city → "Roto Rooter Cleveland" (see plan: matching). |
| `status` | optional → defaults `prospect` | platform | `customer` \| `prospect` | The pipeline only knows customer vs not. Blank imports as `prospect`. `opp` is never in a file (rep-set). Hard rule: a customer is never downgraded to prospect on re-import. |
| `address` | optional | platform | string | USPS-standardized, then title-cased for display, abbreviations kept ("123 Main St Ste 200"). Never a PO box: it is stripped, and a company with no street left goes to review. Matching uses the canonical (uppercase/abbreviated) form. |
| `city` | optional | platform | string | |
| `state` | optional | platform | 2-letter | Uppercase. |
| `zip` | **required** | platform | 5 digits | |
| `address_type` | optional | platform | `residential` \| `commercial` | USPS result for the street address. Blank = unknown (never overwrites a known value on re-import unless the street changed). |
| `phone` | optional | platform | E.164 or 10-digit | No longer required (decision 2026-12-09). |
| `email` | optional | pipeline | email | Company (general) email, e.g. info@. Export only: the importer has no company email field yet. |
| `website` | optional | platform | URL | Root domain is derived by the platform (`lib/util/domain.ts`); domain is **not** a merge key. Never a social or directory page (Facebook, YouTube, Yelp): those export blank. |
| `industry` | optional | platform | string | L2 industry list (`industries.csv`). Maps to `company.industry_primary`. (No subcategory — `industrySub` dropped.) |
| `total_vehicles` | optional | platform | int | VIO only; never estimated. |
| `truck_count` | optional | platform | int | VIO only. |
| `van_count` | optional | platform | int | VIO only. |
| `fleet_mix` | optional | platform | string/JSON | VIO only (`company.fleet_mix`). |
| `priority_score` | optional | platform | int 1–5 | **Pipeline-calculated (SH-11); not required** (decision 2026-12-10). Validated 1–5 only when present. |
| `priority_note` | optional | platform | string | One-line explanation. |
| `owner_email` | optional | platform | email | Resolved to a rep account ID by the importer (unchanged). Blank = unassigned. |
| `program_code` | optional | platform | string | Maps to `source_program_id` (immutable). Blank = distributor-sourced. |
| `touch_interval_days` | optional | platform | int | Customer touch-base interval. |
| `place_id` | optional | platform | string | Google Place ID. **Imported** (approved 2026-12-10): the ZIP map needs it. |
| `latitude` | optional | platform | float | Imported (approved). |
| `longitude` | optional | platform | float | Imported (approved). |
| `source` | optional | pipeline | `client` \| `local_search` \| `vio` \| `platform` | Which tool/source produced the row. |
| `website_status` | optional | pipeline | `verified` \| `name_only` \| `rejected` \| `blocked` \| `none` | SH-6. Blank when a reviewer entered the website. |
| `identity_status` | optional | pipeline→platform (Phase 4) | `verified` \| `unverified` | Whether website/address was confirmed. Platform stores it in Phase 4 (change #7); carried in the file from Phase 1. |
| `excluded_from_cohort` | optional | pipeline→platform (Phase 4) | bool | Blocks a company (and its records) from manufacturer views. Platform respects it in Phase 4 (change #6). |
| `source_program_id` | optional | pipeline | UUID | Resolved program id, for merger/audit provenance (the importer takes `program_code`). |
| `collected_at` | optional | pipeline | ISO date | When the record's data was collected. |
| `priority_signals` | optional | pipeline | JSON | The 7 SH-11 yes/no signals, for the merger's re-score and audit. |

**`place_id` / `latitude` / `longitude` are imported** (approved 2026-12-10): the
`company` table has them and the ZIP map needs pins resolved during data prep.

---

## `contacts.csv`

| Column | Req? | Platform / Pipeline | Type / values | Notes |
|---|---|---|---|---|
| `company_ref` | **required** | pipeline | string | Must match a `company_ref` in `companies.csv`. How a contact attaches to a net-new company. |
| `company_id` | optional | platform | UUID | Set when the company already exists in the platform. |
| `first_name` | **required** | platform | string | |
| `last_name` | optional | platform | string | |
| `title` | optional | platform | string | As written on the source. |
| `email` | optional | platform | email | Merge key (then first+last). Generic inboxes / free-mail tagged (SH-2). |
| `phone` | optional | platform | E.164 or 10-digit | |
| `role_category` | optional | pipeline | enum | owner \| executive \| fleet_or_operations \| purchasing \| office \| sales \| technician \| other (SH-9 / Appendix D). |
| `current_status` | optional | pipeline | `current` \| `historical` \| `unclear` | SH-9 Pass B. |
| `is_suggested_decision_maker` | optional | platform* | bool | Only current + owner/exec/fleet/purchasing. Informational; never the confirmed primary DM (a rep confirms that in-app). |
| `is_possible_contact` | optional | platform* | bool | `true` = nobody has checked this person. `false` when a reviewer resolved the company's card or added the contact, or it came from the distributor's own list. Blank counts as `true`. The company page labels these "Possible contact" until someone confirms them. |
| `source` | optional | pipeline | `source_data` \| `website` | Source data always beats website data on merge. |
| `evidence_url` | optional | pipeline | URL | Page the person was found on. |

**`is_suggested_decision_maker`** is imported as `contact.is_decision_maker = false`
(approved): a pipeline suggestion never becomes a confirmed primary DM; a rep
confirms that in-app.

---

## Decisions — APPROVED by L2, 2026-12-10 (all six as recommended)

1. **`place_id` / `latitude` / `longitude` — imported or pipeline-only?** The
   platform `company` table has them and the ZIP map needs pins resolved during
   data prep (platform overview §4), but OF-1 calls Place ID a column the
   importer ignores. **Recommend: import them** (extend the importer to accept
   place_id/lat/lng) so the map works without the app geocoding. Confirm.
2. **`status` default.** Blank `status` imports as `prospect`. Confirm (vs.
   making `status` required in the file).
3. **`company_ref` as the companies↔contacts link.** Net-new companies have no
   `company_id`, so contacts attach via a per-file `company_ref`. Confirm this is
   the key (vs. matching contacts to companies some other way).
4. **`is_suggested_decision_maker` vs the platform's `is_decision_maker`.** The
   platform's flag means a *confirmed* decision-maker (rep-set). The pipeline only
   *suggests*. Recommend importing suggestions as contacts with
   `is_decision_maker = false` and surfacing the suggestion separately, so an
   import never fabricates a confirmed DM. Confirm.
5. **`priority_signals` format** — a JSON blob in one column (recommended, keeps
   the CSV stable) vs. seven boolean columns. Confirm.
6. **Carrying Phase-4 columns now.** `identity_status` and `excluded_from_cohort`
   are produced from Phase 1 but only *stored* by the platform in Phase 4.
   Recommend keeping them in the file format from the start so the format doesn't
   change later. Confirm.
