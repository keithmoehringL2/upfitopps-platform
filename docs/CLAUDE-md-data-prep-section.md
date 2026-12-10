## Data prep pipeline (add this section to CLAUDE.md)

- **Spec:** `docs/PRD-data-prep.md` is the source of truth for the data prep
  pipeline. `docs/platform-overview.md` gives platform background; where the two
  disagree, the PRD wins.
- **Where the code lives:** the pipeline worker is Python 3.12 under
  `prep-worker/`, deployed to Render as a Docker container (Python + Playwright).
  The admin UI for it lives in the existing Next.js admin portal ("Data prep" area).
- **Database:** a separate Neon database named `prep` (dev and prod). Its schema is
  owned by Drizzle migrations in this Next.js repo; the Python worker reads and
  writes but never runs migrations.
- **Reference data:** starting lists live in `prep-worker/seed/`
  (`industries.csv`, `sic_mappings.csv`, `abbreviations.csv`). They are seed data
  for versioned settings tables, not hard-coded values.
- **VIO reference:** `prep-worker/reference/vio_rollup.py` is the working VIO
  roll-up logic L2 already uses. The VIO processor (PRD section VP) should
  reproduce its results.
- **How to work:** one build phase at a time, as listed in the PRD's "Build
  phases". Don't start a phase until the previous one is reviewed.
- **First task:** draft the standard output format for `companies.csv` and
  `contacts.csv` (PRD requirement OF-1) from the platform importer's schema in
  `lib/db/schema.ts`, and stop for review before building anything else.
- **Hard rules (never break):** a customer is never exported as a prospect; an
  existing `source_program_id` never changes; two confirmed addresses never merge;
  platform and client data come before website, Google and VIO values.
- **Secrets:** API keys come from environment variables only (Vercel and Render).
  Never commit keys or write them to the database.
