# prep-worker

The Python background worker for the UpfitOutreach data prep pipeline. It claims
stage jobs from the separate `prep` Neon database and runs them. It **reads and
writes** the prep database but **never runs migrations** — the schema is owned by
the Drizzle migrations in the Next.js repo (`lib/db/prep-schema.ts` →
`drizzle-prep/`, applied with `npm run db:migrate:prep`).

## Layout

```
prep-worker/
  worker/            # the worker package (python -m worker)
    config.py        # env-driven config
    db.py            # psycopg connection (dict rows, explicit transactions)
    jobs.py          # claim (FOR UPDATE SKIP LOCKED), running/done/retry, timings
    stages.py        # stage handler registry (+ 'noop' stub)
    __main__.py      # claim loop + signal handling
  seed/              # seed CSVs loaded into the versioned reference tables (Piece 8)
    industries.csv
    sic_mappings.csv
    vio_name_abbreviations.csv
  schema/            # shared standard-output format spec (companies/contacts)
  pyproject.toml
  Dockerfile         # python:3.12-slim + Playwright chromium
```

## Run locally

```bash
cp .env.example .env            # set PREP_DATABASE_URL to the prep DB
python -m venv .venv && source .venv/bin/activate
pip install -e .
set -a && . ./.env && set +a    # export the vars
python -m worker
```

With no pending jobs the worker idles, polling every `PREP_WORKER_POLL_SECONDS`.

## How jobs work

- Each tool run (`prep_runs`) is split into **stage jobs** over batches of records
  in `prep_jobs`. A failed batch retries (up to `PREP_WORKER_MAX_ATTEMPTS`)
  without redoing finished batches.
- The worker claims the oldest `pending` job with `SELECT … FOR UPDATE SKIP
  LOCKED`, flips it to `claimed`, then `running`, runs the stage handler, and
  marks it `done` (or back to `pending` to retry, else `failed`). Every attempt
  writes a `prep_job_timings` row (stage, record count, start, finish).
- Stage handlers register in `stages.py`. Piece 7 ships only a `noop` stub; the
  real handlers (SH-* clean-up/address/website/name/AI, LS-* search) land in
  later pieces.

## Deploy

Render background worker (dev + prod services), built from this `Dockerfile`.
Set `PREP_DATABASE_URL` in the service environment.
