# PRD – UpfitOutreach Data Prep Pipeline

Dec 8, 2026 · @Keith Moehring

## Overview

The Data Prep Pipeline is a set of four tools in the L2 admin portal. Each turns raw data into records ready to import into UpfitOutreach, and each runs on its own, started manually by L2 staff. Distributors, reps and manufacturers never see it.

**The four tools**

| Tool | Input | Output |
| --- | --- | --- |
| Client data processor | The distributor's client file, already cleaned up by hand | Import-ready file |
| Local search processor | Industries + a territory | Import-ready file of local businesses found on Google |
| VIO processor | An Adrian Steel VIO file | Import-ready file of the registering companies |
| Data merger | Two or more labeled files: processor outputs and/or the platform's own export | One combined, deduplicated import-ready file |

Any tool can be used alone. If all you need is local businesses in a territory, run only the local search processor and import its file. Combining only happens in the merger, and only when you choose to run it.

**Problem.** Each distributor arrives with different, messy, overlapping data. Combining it by hand in Colab and spreadsheets is slow, hard to audit, and different every time.

**Goal.** A repeatable process that produces a trustworthy import quickly, without over-processing. Where data is reliable, it's used. Where it isn't, it's left blank or sent to a person, never guessed.

**Users.** L2 operators only.

**Every output file, from every tool, uses one standard format:** the platform's import columns plus a few extra columns the merger needs (source, Place ID, website status, manufacturer program, collection dates). So any file can go straight into the platform or into the merger.

**Success measures**

| Measure | Target |
| --- | --- |
| Operator time from start to an import-ready file, for \~5,000 companies | Under 2 working days per tool run |
| Precision of automatic merges in the merger, from a hand-checked sample of 50 | ≥ 98% |
| Platform import preview errors | 0 |
| Records with a verified website or Google listing | Reported each run; baseline set in the pilot |

Detailed processing rules live in the [pipeline specification](https://claude.ai/artifact/Y6bLDmPCCG7Vy2dSYusenr). Where the two differ, this PRD reflects the latest decisions.

## Scope

Version 1 delivers the four tools, a shared set of components they all use, and the platform changes needed to import their files and export existing records.

**In scope (v1)**

- Client data, local search and VIO processors, each started manually and runnable alone.
- The data merger, taking two or more labeled files: processor outputs and/or the platform's export of existing companies.
- Shared components: upload and column mapping, clean-up, USPS address check, website discovery, verification and crawl, name check, Google Places lookup, contact extraction, priority score.
- One standard output format for every tool.
- Review panel, run dashboard, partial exports, audit export to Google Sheets or CSV.
- Versioned settings; manual corrections and match decisions saved per company.

**Out of scope**

- Anything distributors, reps or manufacturers use: the pipeline is L2-only.
- Opportunity status: reps set it in the platform.
- Legal names, DBA names, name aliases and alias domains.
- Industry subcategories, fleet mix and purchase dates.
- Estimating fleet size or anything else not backed by a source.
- Automatic runs, schedules or reprocessing: every run is started by an operator.
- Linking related locations: that's the platform's "Same As" button.

**On hold**

- Editing in the audit sheet: read-only for now, may be revisited later.

## Operator workflow

Each tool has its own page in the admin portal's Data prep area. An operator runs whichever tools the distributor's data calls for, in any order, and decides when to merge.

```mermaid
flowchart TD
  CF[Client file] --> CP[Client data processor]
  IT[Industries + radius] --> LS[Local search processor]
  VF[VIO file + selected industries] --> VP[VIO processor]
  CP --> F1[Import-ready file]
  LS --> F2[Import-ready file]
  VP --> F3[Import-ready file]
  F1 --> MG[Data merger: 2+ labeled inputs, platform wins]
  F2 --> MG
  F3 --> MG
  PE[Platform export: existing companies + IDs] --> MG
  MG --> IMP[UpfitOutreach platform import: known IDs update, new IDs added]
  F1 -.->|import on its own| IMP
  F2 -.->|import on its own| IMP
  F3 -.->|import on its own| IMP
```

Processors share components: clean-up, address check, website crawl, name check, Places, contacts, priority.

Each processor produces an import-ready file in the same format. Import it directly, or combine two or more (plus the platform's export) in the merger first.

**Client data processor**

1. Upload the client file (already cleaned up by hand).
2. Map columns: headers are matched automatically; unmatched columns must be mapped or marked "don't import"; status and owner values are mapped on the same screen; preview, then confirm.
3. Run: clean-up, address check, website verification and crawl, Places lookup, contacts, missing data filled, priority score
4. Work the review items, audit, and export the import-ready file.

**Local search processor**

1. Choose industries from L2's list and a territory: a center point and a radius. The search list is shown before it runs.
2. Run: Google discovery with a coverage check (up to 3 rounds), website verification and crawl, contacts, address check, priority score.
3. Work the review items, audit, and export the import-ready file.

**VIO processor**

1. Upload the VIO file, map its columns (saved, so later VIO files pre-fill), and select which industries from L2's list to include in this run, e.g. only HVAC and plumbing, or including dealerships or government.
2. Run: map SIC codes to industries and keep only the selected ones, roll vehicles up to companies, Places lookup and coordinates, website verification and crawl, contacts, priority score.
3. Work the review items (including the VIO entity check), audit, and export the import-ready file.

**Data merger**

1. Pick two or more inputs: completed processor runs, uploaded import-ready files, and/or the platform's export of the distributor's existing companies. Label each one (platform, client, local search, VIO).
2. Run: match across all inputs, apply the locations rule, choose each field's value (platform first), apply the status and attribution rules, merge contacts, re-score priority.
3. Work match review, audit, and export the combined import-ready file.

**Importing.** Any tool's file goes through the platform importer's preview and commit. Records with an existing company ID update that company; new IDs are added as new companies. If the distributor already has companies in the platform, the dashboard warns before a processor file is exported on its own, and suggests merging with the platform export first.

## System architecture

```mermaid
flowchart LR
  UI[Admin portal: Data prep UI, L2 staff only] <-->|runs, decisions, jobs| DB[(prep Postgres database)]
  W[Pipeline worker: Python, runs the four tools] <--> DB
  W <--> FS[(File storage: uploads, page cache, exports)]
  W --> GP[Google Places API]
  W --> AV[Address-check vendor, USPS]
  W --> WEB[Company websites + headless browser]
  W --> AI[AI model provider]
  W --> GS[Google Sheets API]
  FS -->|companies.csv + contacts.csv| PF[UpfitOutreach platform importer]
  PF -->|platform export for the merger| FS
  PF -->|rep list| UI
```

Operators work in the admin portal; all processing runs in a separate background worker, because runs take hours and can't run inside web requests. The worker writes to its own `prep` database and file storage, calls the external services, and produces the export files the existing platform importer takes in. The platform stays untouched by pipeline data until an operator imports a batch. For the merger, the platform's export of existing companies comes back into file storage the same way.

## Functional requirements

Requirements are numbered by area so build tickets and tests can refer to them. Shared components come first, then each tool, then the screens and settings they share.

**Standard output format (OF)**

- **OF-1** Every tool exports `companies.csv` and `contacts.csv` in one standard format: the platform's import columns plus pipeline columns. The importer auto-maps every column that has a platform field, including `company_id` (updates that company), `status` (prospect / customer), Place ID, latitude, longitude and `source` (the company's lead source). It labels the rest as prep details and doesn't store them (website status, identity status, `source_program_id`, `excluded_from_cohort`, collection dates, priority signals). *(Updated 2026-12-17.)*
- **OF-2** Every company has a company ID. Processors create new IDs; the merger keeps a platform ID when a record matches one, and creates new IDs otherwise.
- **OF-3** Any tool's output can be imported directly or used as merger input.
- **OF-4** Every platform company has a lead source: Local Search, VIO or Customer Data, ranked in that order. A higher source takes a record over and a lower one never does, so a client's customer data owns a company VIO also found. A file with no `source` column, and any company entered by hand, is Customer Data. *(Decided 2026-12-17.)*

**Shared components (SH)**

- **SH-1 Upload and mapping.** CSV or XLSX upload. Headers are matched by exact name, normalized name and a synonym list. Unmatched columns must be mapped or marked "don't import"; required fields (company name, plus address or phone) must be mapped. Status values map to customer/prospect (current and past customers = customer). Owner values map to the distributor's rep accounts or "unassigned". Preview before import. Mappings are saved per distributor and source.
- **SH-2 Clean-up.** Names: trimmed, title case, legal suffixes removed, and for "X dba Y" only Y kept. Addresses parsed. Phones in E.164. Websites reduced to a root domain (social and directory pages don't count). Emails validated, with generic inboxes and free-mail domains tagged. Industry labels mapped to L2's single industry list; unmapped labels go to review.
- **SH-3 Address check.** Every address goes through the certified USPS vendor: standardized address, valid delivery point, residential/commercial flag, multi-unit building flag.
- **SH-4 Website discovery.** Candidates in order: source URL → contact email domains (free-mail skipped) → Google listing → one search on name + city.
- **SH-5 Website crawl.** Cache first: before fetching anything, check whether the domain is already in the page cache, from any earlier run or tool, within the rescan interval (12 months by default). If it is, use the cached pages and skip the crawl. If not, crawl once: home and contact pages to verify; if verified, about, team, services, locations and areas-served pages in the same pass. Up to \~15 pages, same domain, two clicks deep. Pages found through home-page links, the sitemap and common URLs, matched to per-type keyword lists; AI classifies the link list only when a needed page type isn't found. Headless browser for JavaScript-heavy sites. Pages cached and shared across all tools.
- **SH-6 Website status.** `verified` (name matches + phone or address on the site), `name_only`, `rejected`, `none`.
- **SH-7 Name check.** Exact match after clean-up passes. Otherwise the name is scored: ≥ 0.90 passes, 0.60–0.89 goes to an AI check (same business yes/no/unsure, the name used on the site, evidence), lower fails. Unsure, parent company or division → review.
- **SH-8 Places lookup.** Search by name + phone, then name + city, never by address alone. Returns Place ID, coordinates, phone, website, business status, review count.
- **SH-9 Contacts.** From the source data and the website only. AI Pass A extracts people, services, locations and areas served from cached page text. Pass B (a stronger model) makes the founder-vs-current-operator call. Only current people in a decision-making role are marked as suggested decision-makers. People merge on email, then first + last name; source data always beats website data.
- **SH-10 Within-source deduplication.** Each processor removes duplicates inside its own input with the same matcher the merger uses. Two confirmed addresses are never merged (one record per location).
- **SH-11 Priority score.** Seven yes/no signals: VIO fleet record, commercial address, website updated in the last 12 months and mobile-ready, 3+ named team members, 5+ services, 3+ areas served, 20+ Google reviews. Score: 0 signals = 1, 1 = 2, 2 = 3, 3–4 = 4, 5+ = 5; one-line explanation listing the signals. Each tool scores with the signals it has; the merger re-scores on the combined signals.
- **SH-12 Records without a verified website or Place ID** are kept, matched on phone + address, and marked `unverified`.

**Client data processor (CP)**

- **CP-1** Input: one client file, already cleaned up by hand. Uses SH-1 to SH-12.
- **CP-2** Client values always win over website and Google values; those are kept as secondary values and used only to fill empty fields.
- **CP-3** Status and owner come only from the client file.

**Local search processor (LS)**

- **LS-1** Input: industries chosen from L2's list, and a territory defined as a center point (an address or ZIP code) plus a radius. ZIP code lists aren't supported. Builds the search list (each industry keyword × each area cell inside the radius, cells small enough to stay under Google's result cap) and shows it before running.
- **LS-2** Results deduplicated by Place ID as they arrive.
- **LS-3** Coverage check: re-run a sample of searches with alternate keywords, at most 3 rounds, stopping early when a round finds nothing new. New-business count recorded per round.
- **LS-4** Permanently closed businesses and excluded place types go to holdback with a reason. Every search is logged (keyword, area, date, results).
- **LS-5** All records are prospects with no owner and no `source_program_id`. Fleet fields stay blank.

**VIO processor (VP)**

- **VP-1** Input: one VIO file. Column mapping saved, so later VIO files pre-fill.
- **VP-2** Vehicles rolled up to one record per company per confirmed address, based on L2's existing Colab notebook. Fleet fields: total vehicles, trucks, vans.
- **VP-3** One master SIC mapping table maps every SIC code to an industry on L2's list (dealerships, government, HVAC, plumbing and so on). For each run, the operator selects the industries to include; only records whose SIC code maps to a selected industry are processed. The rest are set aside with the reason "industry not selected". With no industry selected, everything is processed except Auto Dealers and Vehicle Leasing & Rental, which are kept only when explicitly selected (decision 2026-12-16).
- **VP-4** Nothing is excluded automatically by industry; inclusion is set per run (VP-3). Owners whose name looks like a person or a holding company go to the VIO entity check. Dealers and vehicle lessors are handled by industry only (VP-3): there is no name-based lessor/dealer check, and the VIO lienholder (SECONDARY_NAME) and REG_CARRIER_TYPE are not used (decision 2026-12-16: the keyword check flagged ordinary businesses whose trucks are financed or leased).
- **VP-5** Every record carries `source_program_id` and the VIO marker; status is prospect.
- **VP-6** VIO names are abbreviated and cut off at 30 characters. They're expanded with L2's abbreviation table for searching and matching only; the record's name comes from the website or Google whenever one is found (appendix C).

**Data merger (MG)**

- **MG-1** Input: two or more labeled inputs, from completed processor runs, uploaded import-ready files, and/or the platform export. Labels: platform, client, local search, VIO.
- **MG-2** All inputs are matched in one pass with a record-linkage library chosen in the pilot (Splink, Zingg or dedupe). Hard rules first: recorded match decisions win, two confirmed addresses never merge, different distributors never match.
- **MG-3** Scoring signals: verified domain, Place ID, phone, full address (the unit must match at multi-unit buildings), name similarity, distance, ZIP, with penalties for conflicting identifiers. Bands: auto-merge at ≥ 80 with an exact key (domain, Place ID, phone, or phone + address); review at 50–79; separate below 50. Auto-merges at 80–89 get an AI second check.
- **MG-4** Shared phones and domains (franchises, answering services) are suggested automatically and confirmed in review; confirmed ones count for less.
- **MG-5** Field values come from a fixed source order: platform → client → verified website → Google → VIO. Losing values are kept as secondary values.
- **MG-6** Hard rules beat source order: a customer is never exported as a prospect, and an existing `source_program_id` never changes.
- **MG-7** Company IDs: a merged record that includes a platform record keeps that platform ID; otherwise it gets one new ID. Two existing platform IDs are never merged automatically; they're listed for "Same As" in the platform.
- **MG-8** Existing customers that match a VIO record get `excluded_from_cohort`.
- **MG-9** Contacts merge within each company on email, then first + last name; platform and client values win.
- **MG-10** Priority is re-scored on the combined signals.

**Review panel (RV)**

- **RV-1** Six queues: M1 match review (merger); M2 list confirmations (unmapped industry labels, place types, shared identifiers); M3 VIO entity check (VIO processor); M4 identity and name checks (processors); M5 contact spot-check, top 10% by priority (processors); M6 import preview errors (all).
- **RV-2** Each item shows the records side by side, the signals that fired, map pins and a website preview. One-click decisions with a required reason code.
- **RV-3** Decisions are saved and re-run only the affected companies. A merge of two client or platform records needs a second reviewer.
- **RV-4** Unresolved records can be moved to holdback with the reason "unresolved review".

**Dashboard and export (EX)**

- **EX-1** Each run's dashboard shows counts and timings per stage, and records by state: ready, in progress, needs review, held back. Each distributor's Data prep page also shows an alert when its cached website scans are older than the rescan interval (12 months by default). Rescans are only ever started manually.
- **EX-2** Records with an open match review or VIO entity check aren't ready.
- **EX-3** The operator selects ready records (all, or filtered by score, area or source), previews the batch and exports it. Hard checks run on every batch; failing records stay behind, the rest export.
- **EX-4** Exported records are locked: nothing reprocesses them automatically.
- **EX-5** Before a processor file is exported for a distributor that already has companies in the platform, the dashboard warns and suggests merging with the platform export first.

**Audit (AU)**

- **AU-1** Any list can be opened as a Google Sheet or downloaded as a CSV, showing each record's final values beside every input's value and where each came from. The sheet is read-only; corrections are made in the review panel.

**Settings (ST)**

- **ST-1** Adjustable settings (thresholds, mapping tables, keyword lists, the SIC-to-industry mapping, free-mail domains) are versioned. Each company stores the settings version it was processed under.
- **ST-2** A settings change applies only to runs started afterwards. Re-applying it to earlier records needs an explicit selection, a preview of the changes, and approval.
- **ST-3** Hard rules are fixed in code, not settings: status never goes backwards, attribution never changes, confirmed addresses never merge, platform and client data come first.

## Data model

All four tools share one new Postgres database, separate from the platform's, plus one file-storage bucket. Each tool run is a row in `prep_runs`; its records point back to that run. Every distributor-specific table carries `distributor_id`, so one distributor's data can be filtered or fully deleted.

**Storage**

| Store | Holds |
| --- | --- |
| `prep` Postgres database (Neon, alongside the platform's) | Everything below |
| File storage bucket (Vercel Blob or S3) | Uploaded files as received; cached website page text (shared by all tools); export files |

**1. Runs and uploads**

| Table | Purpose | Key columns |
| --- | --- | --- |
| `prep_runs` | One row per tool run | id, distributor\_id, tool (client / local\_search / vio / merge), status, selected\_industries, center\_point and radius (local search), settings\_version, started\_by, started\_at |
| `source_files` | Each uploaded file | id, run\_id, kind (client / vio / platform\_export / import\_ready), storage\_path, row\_count, mapping\_template\_id |
| `merge_inputs` | What a merge run combined | merge\_run\_id, input\_run\_id or source\_file\_id, label (platform / client / local\_search / vio) |
| `mapping_templates` | Saved column, status and owner mappings | id, distributor\_id, kind, version, column\_map, status\_map, owner\_map |
| `raw_rows` | Uploaded rows, unchanged | id, source\_file\_id, row\_number, data (json) |

**2. Records and companies**

| Table | Purpose | Key columns |
| --- | --- | --- |
| `source_records` | One cleaned record per input row (per rolled-up company for VIO, per Place ID for local search, per company for merger inputs) | id, run\_id, label, company\_id\_in (platform or earlier ID, if any), name, street, unit, city, state, zip5, phone, website, root\_domain, website\_status, place\_id, lat, lng, industry, rdi, multi\_unit, status, owner\_id, fleet counts, source\_program\_id, SIC, review count |
| `companies` | A run's output records, one per business location | id (company ID), run\_id, distributor\_id, name, address, phone, website, place\_id, lat, lng, industry, fleet counts, status, owner\_id, source\_program\_id, excluded\_from\_cohort, identity\_status, priority\_score, priority\_signals, priority\_explanation, state (in progress / ready / exported / held), hold\_reason, settings\_version, locked |
| `company_links` | Which input records make up each output record | company\_id, source\_record\_id, score, signals, decided\_by, decided\_at |
| `field_values` | Every input's value for each company field | company\_id, field, value, source (platform / client / vio / places / address\_check / website / website\_ai / manual), collected\_at, selected |
| `contacts` | People per company | id, company\_id, first, last, title, email, phone, role\_category, current\_status, source, is\_suggested\_decision\_maker, evidence\_url |

**3. Review and decisions**

| Table | Purpose | Key columns |
| --- | --- | --- |
| `review_items` | Review queue items | id, run\_id, queue (M1–M6), company\_ids, payload, status, resolved\_by, resolved\_at |
| `decisions` | Permanent decisions, reused by later runs | id, distributor\_id, type (match / no match / correction / exclude / same-as candidate), subject ids, field, value, reason\_code, decided\_by, decided\_at |

**4. Google and web**

| Table | Purpose | Key columns |
| --- | --- | --- |
| `search_log` | Every Google search run | run\_id, keyword, area, round, results\_count, new\_place\_ids, run\_at |
| `web_pages` | Index of cached pages, shared by all tools | root\_domain, url, page\_type, fetched\_at, content\_hash, storage\_path, rendered |
| `ai_calls` | Each AI call | run\_id, company\_id, purpose, model, tokens, cost, result (json), called\_at |

**5. Settings and reference lists (versioned)**

| Table | Purpose |
| --- | --- |
| `settings_versions` | Thresholds and options (match bands, name cut-offs, signal thresholds, rescan interval) |
| `industries` | L2's industry list |
| `sic_mappings` | SIC code → industry (master list; industries are selected per run) |
| `place_type_mappings` | Google place type → industry or "exclude" |
| `industry_keywords` | Search keywords per industry |
| `header_synonyms` | Column-header synonyms per field |
| `page_keywords` | Link keywords per page type |
| `name_words` | Generic trade words and abbreviations for name checks |
| `service_lists` | Services per industry |
| `free_mail_domains` | Free and internet-provider email domains |
| `shared_identifiers` | Confirmed shared phones and domains |

**6. Export**

| Table | Purpose | Key columns |
| --- | --- | --- |
| `export_batches` | Each export | id, run\_id, filter, record\_count, checks\_result, files, exported\_by, exported\_at |
| `export_rows` | What was sent for each company | batch\_id, company\_id, row (json) |

**Retention**

| Data | Kept |
| --- | --- |
| Runs, companies, links, field values, contacts, decisions, holdback, export batches | Until the distributor is offboarded |
| Uploaded files and raw rows | About 12 months |
| Cached website pages | Until the next rescan replaces them (12 months by default) |
| Full AI responses | About 90 days; extracted results and evidence stay with the record |
| Scratch data (candidate pairs, low scores) | Deleted at the end of each run |

## Integrations

The pipeline connects to six external services and two parts of the existing platform. Every external call is logged with its cost, so spend can be reported per run.

**External services**

| Service | Used for | Notes |
| --- | --- | --- |
| Google Places API | Discovery (Text Search by keyword + area); lookup by name + phone or name + city; Place ID, coordinates, phone, website, business status, review count | Request only the fields needed (field masks set the cost). Results deduplicated by Place ID |
| Address-check vendor (certified USPS) | Standardized address, valid delivery point, residential/commercial flag, multi-unit building flag | Candidates: Smarty, Melissa, Loqate. Chosen on price, coverage and the right to store results. USPS's own API isn't used |
| Website fetching | Plain HTTP fetch of home, contact, about, team, services, locations and areas-served pages; sitemap | Polite crawling: identify the crawler, respect robots.txt, limit requests per site |
| Headless browser (e.g. Playwright) | Rendering JavaScript-heavy sites when a plain fetch returns little text | Runs inside the pipeline worker |
| AI model provider (e.g. Claude via the Anthropic API) | Pass A extraction; Pass B judgment calls (founder vs. operator, name checks, borderline merges, descriptions); classifying link lists | Batch processing where available. Budget alerts per run |
| Google Sheets API | Audit export of any list to a Google Sheet | Via an L2 service account; sheets shared with the operator |

**Platform (internal)**

| Part | Used for |
| --- | --- |
| Admin portal | Hosts the Data prep area: one page per tool, plus the dashboard, review panel and export |
| Distributor users | The rep list for owner mapping |
| Platform importer | Takes any tool's `companies.csv` and `contacts.csv`. Existing company IDs update that company; new IDs are added as new companies. Preview, commit and rollback stay as they are |
| Platform export (new) | Exports a distributor's existing companies and contacts in the standard format, as the merger's "platform" input |

**Libraries (no external service)**

- Record linkage: Splink, Zingg or dedupe, chosen in the pilot.
- Address parsing (libpostal or usaddress), phone parsing (libphonenumber), domain parsing (public-suffix list).

## Platform changes required

The pipeline needs eight changes on the platform side. The first four are needed before the first import; the platform export is needed before the merger can be used.

| # | Change | Why | Needed for |
| --- | --- | --- | --- |
| 1 | **Importer matches on company ID.** Existing IDs update that company; new IDs create new companies. A shared domain is no longer treated as a duplicate | One permanent key for every company; franchise locations share one website | First import |
| 2 | **Two statuses on import:** `customer` and `prospect`. Prospect is imported as the platform's starting state; reps set opportunity status in the app | The pipeline only knows customer or not | First import |
| 3 | **Owner assigned from `owner_id`** (the platform rep account ID) | Ownership carries over from the client's CRM | First import |
| 4 | **Data prep area in the admin portal:** a page per tool, run dashboard, review panel, export | Where L2 operators work | First import |
| 5 | **Platform export** of a distributor's companies and contacts in the standard format, including company ID, status, owner, `source_program_id` and `excluded_from_cohort` | The merger's "platform" input, so re-imports land on existing records | Data merger |
| 6 | **`excluded_from_cohort`** respected in manufacturer totals when the distributor's setting is "VIO only" | Keeps existing customers found in VIO out of "VIO only" reporting | Manufacturer reporting |
| 7 | **`identity_status = unverified`** shown on the company record | Reps can see which companies were matched on phone + address only | Rep experience |
| 8 | **"Same As" button:** makes a company a child of another; the child leaves all cadences and queues; the parent lists its children in a collapsed section. The merger's list of likely duplicates already in the platform is worked here | Linking locations that turn out to be one buyer, and existing duplicates | Data merger |

**Related platform setting (outside the pipeline):** a per-distributor, per-manufacturer visibility setting for outreach activity (All / VIO only / None). "All" includes existing customers; "VIO only" leaves out existing customers flagged as excluded from the cohort, and Google-only companies; "None" shows nothing. In every case the manufacturer sees totals only, never individual companies. The pipeline's `source_program_id` and `excluded_from_cohort` tags drive the "VIO only" setting.

## Build notes

These are the recommended technical choices for the build. Confirm or change them before development starts; anything marked "recommended" is open to change.

| Area | Decision |
| --- | --- |
| Worker language | **Python 3.12** (recommended). The record-linkage libraries, address/phone parsers and L2's VIO Colab notebook are all Python |
| Worker hosting | **Render (decided).** One small always-on background worker that claims jobs from the jobs table, deployed from the repo as a Docker container (Python + Playwright), with dev and prod services. Increase the instance size if crawling or matching needs more memory. Once Render Workflows (billed per task hour) is out of beta, it can replace the always-on worker to cut idle cost. Vercel can't run multi-hour jobs |
| Job queue | Jobs table in the `prep` database, claimed with `SELECT … FOR UPDATE SKIP LOCKED` (or a Postgres-backed queue library such as Procrastinate). No extra queue service |
| Job design | Each tool run is split into stage jobs over batches of records. A batch that fails can be retried without redoing finished batches. Every job writes its start, end and record count to a timings table |
| Admin UI | Lives in the existing Next.js admin portal (Data prep area). It writes runs and decisions to the `prep` database and creates jobs; it never runs processing itself |
| Database | A separate Neon database `prep`, with dev and prod instances. **Schema owned by Drizzle migrations in the Next.js repo** (recommended), so there's one source of truth; the Python worker reads and writes but doesn't run migrations |
| File storage | Vercel Blob or an S3-compatible bucket (S3 or Cloudflare R2), one bucket per environment |
| Repo layout | One repository: the worker under `prep-worker/`, shared format definitions under `prep-worker/schema/`, docs under `docs/` |
| Vendor adapters | Address check, AI provider and Places calls go through small adapter interfaces, so building doesn't wait for the vendor choice made during Phase 1 and vendors can be swapped |
| Headless browser | Playwright inside the worker container, used only when a plain fetch returns too little text |
| Secrets | Environment variables on Vercel and on the worker host; never in code or the database |
| Testing | The \~50-case test set as automated tests with expected outputs; standard-format files checked against a written column spec; every pull request runs both |
| Build order | Start with the standard output format (columns, types, required fields) for `companies.csv` and `contacts.csv`, drafted from the platform importer's schema and reviewed by L2 before anything else is built |

## Non-functional requirements

The pipeline must keep each distributor's data separate, stay within predictable cost, and finish a typical distributor in hours of machine time, not days.

| Area | Requirement |
| --- | --- |
| Access | L2 staff only, through admin portal sign-in. No distributor, rep or manufacturer access. Every operator action is logged with who and when |
| Isolation | Every query is scoped by `distributor_id`. Client records from different distributors never meet. A distributor's data can be fully deleted on offboarding |
| Secrets | API keys (Google, address vendor, AI provider, Sheets) live in environment secrets, never in the database or code |
| Long-running jobs | Runs execute in a background worker, not in web requests. Jobs can resume after a failure without redoing finished steps, and the dashboard shows progress per stage |
| Performance | No targets yet. Every run logs how long each stage takes and how many records it processed. The timings are shown on the dashboard and kept for comparison across runs, so targets can be set later from real numbers |
| Cost | Every paid call (Places, address check, AI) is logged with its cost. Budget alerts per run. The run report shows cost per import-ready record |
| Crawling | Identifies itself, respects robots.txt, limits requests per site, and times out slow sites |
| Reproducibility | Each company records the settings version it was processed under. Exported records are locked |
| Observability | Errors per stage, external-call failures and retries are logged and visible on the dashboard |
| Data quality | Hard checks on every export: no customer exported as a prospect, no changed `source_program_id`, unique company IDs, required fields present, valid owner IDs, no two exported records at one confirmed address unless a decision says so |

## Build phases

The build runs in four phases, starting directly with Phase 1. The pilot is folded into the phases: Phase 1 uses one distributor's real data to choose vendors and set thresholds, and Phase 2 brings in the VIO notebook. Each phase ends with a tool that can be used on its own. Dates are set as the first phase shows the real effort.

| Phase | What's built | Done when |
| --- | --- | --- |
| **1. Shared components + local search processor** | `prep` database, file storage, Render worker; standard output format (OF), reviewed first; shared components SH-1 to SH-12, including AI contact extraction; local search processor (LS); review panel; dashboard and export (EX); audit export as CSV; platform changes 1–4. **Pilot work folded in:** run on one distributor's real territory; trial the address-check vendors and choose one; choose the record-linkage library; build the first test cases (franchise locations, a company that moved, a business with no website); set starting thresholds | A local-search-only file for one distributor imported with zero preview errors; address vendor and linkage library chosen; first test cases passing |
| **2. Client data and VIO processors** | Client data processor (CP), tested on about 500 real client rows; VIO processor (VP) built from the Colab notebook, with the SIC mapping table, industry selection per run, and the abbreviation table; VIO entity check queue; test cases added for a lessor, a customer in VIO, cut-off VIO names | A client-only file and a VIO-only file each imported on their own; full test set (about 50 cases) written and passing |
| **3. Data merger** | Data merger (MG) with all four input labels; platform export (change 5); "Same As" button and duplicate list (change 8) | Platform export + two processor files merged and re-imported: existing company IDs updated, new ones added, no duplicates created; matching precision ≥ 98% on a hand-checked sample |
| **4. Hardening** | Settings versioning with preview-before-reapply (ST); Google Sheets audit export (AU); cost and error reporting on the dashboard; platform changes 6–7 | Second distributor onboarded without code changes |

## Decisions and references

All earlier open questions are answered. One topic is on hold.

**Decisions (2026-12-08)**

1. **Client data wins** in the client data processor, including address and main phone. Website and Google values are kept as secondary values.
2. **Files from one processor are scored on that tool's signals only.** The merger re-scores on the combined signals.
3. **Manufacturer visibility is a distributor setting: All / VIO only / None.** "All" includes existing customers. Manufacturers only ever see totals, never individual companies. What reaches each manufacturer's reporting is decided by this setting, so it doesn't need separate confirmation with Adrian Steel.
4. **Website rescans are manual.** The default interval is 12 months. The dashboard alerts when a distributor's website scans are out of date, and L2 decides how and when to rescan.
5. **No performance targets yet.** Run timings are logged per stage, and targets are set later from real runs.

**On hold**

- Editing in the audit sheet: read-only for now, may be revisited later.

**References**

- [Pipeline specification](https://claude.ai/artifact/Y6bLDmPCCG7Vy2dSYusenr): detailed processing rules. It predates the four-tool structure and the review decisions; this PRD is current.
- UpfitOutreach platform overview (project doc `UPFITOUTREACH-PLATFORM-OVERVIEW.md`): roles, import mechanics, manufacturer isolation.

## Technical appendix

The detailed rules the requirements refer to. Numbers here are starting settings, versioned and tuned after the pilot. This appendix replaces the older pipeline specification wherever they differ.

**A. Field source order (merger, MG-5; processors use the same order for the sources they have)**

| Field | Order (first valid value wins) |
| --- | --- |
| Status, owner, touch interval | Platform → client. Never from Google or VIO |
| Name | Platform → client → name used on the verified website → Google → VIO. Legal suffixes removed; for "X dba Y" keep Y. Locations: brand + location |
| Street address, main phone | Platform → client → verified website → Google → VIO |
| Website | Platform → client → verified website found in discovery |
| Place ID, lat/lng | Google only |
| Industry | Platform → client (mapped) → VIO (SIC mapped) → Google place type (mapped) |
| Fleet: total vehicles, trucks, vans | VIO only. Never estimated |
| `source_program_id` | Set once from VIO; never changed |

**B. Matching scores (MG-3, SH-10)**

| Signal | Points | Notes |
| --- | --- | --- |
| Same root domain, both `verified` | +60 | `name_only` on either side: +40. Halved for a confirmed shared domain |
| Same Place ID | +50 |  |
| Same main phone | +40 | Halved for a confirmed shared phone |
| Same full address (street number + street + ZIP) | +25 | Unit ignored, unless the address check flags a multi-unit building; then the unit must match |
| Name similarity | 0 to +30 | ≥ 0.95 = +30, 0.85 = +20, 0.75 = +10 |
| Distance between coordinates | +10 if < 150 m; 0 if < 2 km; −20 if > 25 km |  |
| Same ZIP | +5 |  |
| Different phone **and** different verified domain | −25 |  |
| Different street number, same street | −15 |  |

Capped at 100. Auto-merge: ≥ 80 with an exact key (verified domain, Place ID, phone, or phone + full address). Review: 50–79, or ≥ 80 with no exact key. Separate: < 50. A record scoring ≥ 80 against two companies goes to review. Two confirmed addresses never merge. Examples: no website, same phone + address + name = 95 (merge); same phone and name, different address in the same town = 70–75 (review: possible move); same building, different phone and name ≤ 40 (separate).

**C. Name check (SH-7)**

1. Collect the site's names: schema.org `name`, `og:site_name`, page title split on separators, H1, logo alt text, footer copyright line.
2. Normalize both sides: legal suffixes and "the" removed; common abbreviations expanded (Bros, Co, Svc, Mech, Elec); generic trade words counted for little (plumbing, heating, cooling, HVAC, air, electric, mechanical, services, contracting, solutions).
3. Score each pair and keep the best: token-set similarity; distinctive-word match (generic words removed: "ABC Mechanical" and "ABC Heating & Cooling" both reduce to "ABC"); one name contained in the other; initials.
4. Bands: exact match after clean-up, or ≥ 0.90, or a distinctive-word match + phone or address on the site = pass. 0.60–0.89, or a distinctive word that's very short or common = AI check. Below 0.60 with no distinctive-word overlap = fail.

**VIO names (VP-6).** Registration names have two problems: abbreviations ("ELGE PLMG HTG", "DMH ELEC") and a 30-character limit that cuts off the end of long names.

- **Abbreviations:** expanded with L2's abbreviation table, loaded into the name-words list. Both sides of a comparison are normalized to the same standard words, so "ELEC" and "Electrical" both become "electric". Unknown abbreviation-like words are listed per run, by frequency, for L2 to add to the table (queue M2); AI may suggest an expansion, but nothing is added without confirmation.
- **Cut-off names:** a name of exactly 30 characters is flagged `name_truncated`. Its last word is treated as a fragment: never expanded from the table, and matched only as the start of a word ("CARLYSLE ENGINEERI" matches "Carlysle Engineering"). The name as a whole is matched as the start of the other name, so missing words at the end don't count against it.
- **Google lookup:** expanded name + city, then expanded name + street address. A flagged fragment is left out of the search text.
- **Fallback name:** if no website or Google name is found, the VIO name is used with known abbreviations expanded, title-cased and the legal suffix removed. A cut-off fragment is kept as is, and the record is marked unverified.
- **Weak names:** names made only of generic words ("Fire Equipment") give matching little to work with; those records rely on address and phone.

AI check output (one call per domain, cached):

```json
{
  "same_business": "yes|no|unsure",
  "relationship": "same_business|parent_company|division|different_business",
  "name": "the name the business uses on its sign and website",
  "evidence": "<= 25 words copied from the site",
  "evidence_url": ""
}
```

Yes + same business = pass, and `name` is used as the website name. Parent company, division or unsure = review (M4). No = fail. When neither phone nor address is on the site, the result always goes to review.

**D. Founder-vs-current-operator prompt (SH-9, Pass B)**

```text
You are extracting people from a commercial business's website text.
Company: {company_name} ({city}, {state}). Today's date: {run_date}.
Pages (each prefixed with its URL and the date it was fetched):
{page_text}

For every named person, return JSON:
{
  "first_name": "", "last_name": "", "title_as_written": "",
  "role_category": "owner|executive|fleet_or_operations|purchasing|office|sales|technician|other",
  "current_status": "current|historical|unclear",
  "evidence_quote": "<= 25 words copied from the page",
  "evidence_url": ""
}
Rules:
- "historical" = described in the past tense, as a founder of an earlier era, retired, deceased, or as having handed the business on.
- "current" = listed on a team, staff or contact page, OR given a present-tense title with no historical signal.
- A founder can also be current ("founded in 2012 by Jane Doe, President"). Only call them historical when a signal says so.
- If the only mention is in a company-history paragraph, use "unclear".
- Never infer a person who isn't named. Never guess a title that isn't written.
- Return [] if no one is named.
```

After the answer: only `current` people with role owner, executive, fleet\_or\_operations or purchasing become suggested decision-makers. `unclear` people are kept but never suggested. If the page's newest copyright year is more than 3 years old, every person from it moves down one level. Client or platform contacts are never changed by this result.

**E. Page-type keywords (SH-5)**

| Page type | Link text or URL contains |
| --- | --- |
| Contact | contact, contact-us, get-in-touch, reach-us |
| About | about, our-story, history, who-we-are |
| Team | team, staff, our-people, meet-the-team, leadership |
| Services | services, what-we-do, plus the industry's service words |
| Locations | locations, offices, branches, find-us |
| Areas served | service-area, areas-we-serve, communities, cities |

Order: home-page links → `/sitemap.xml` → common URLs (`/contact`, `/contact-us`, `/about`, `/team`). Up to \~15 pages, same domain, two clicks deep.

**F. Address rules**

- An address is **confirmed** when it passes the address check and is backed by its own active Google listing or a street address on the company's locations page.
- Two confirmed addresses at the same time = two locations. An address only an older source gives, with no current source backing it = a possible move.
- If name and phone agree but the address doesn't (non-client records): keep the match and store both addresses. Current address = the one on the verified website; with no website, Google's address, flagged for review.

**G. Starter lists**

- **Free-mail domains:** gmail.com, yahoo.com, hotmail.com, outlook.com, live.com, aol.com, icloud.com, msn.com, comcast.net, att.net, sbcglobal.net, verizon.net, bellsouth.net, charter.net, cox.net, earthlink.net, frontier.com, windstream.net.
- **Generic inboxes:** info@, sales@, office@, contact@, service@, admin@, support@.
- **Legal suffixes removed:** LLC, L.L.C., Inc, Incorporated, Co, Company, Corp, Corporation, Ltd, LP, LLP, PLLC, PC.
- **Priority signal thresholds:** website updated within 12 months; 3+ named team members; 5+ services; 3+ areas served; 20+ Google reviews.
