"""UpfitOutreach data prep pipeline worker.

A single always-on background worker (Render) that claims stage jobs from the
`prep` database and runs them. It READS AND WRITES the prep database but never
runs migrations — the Drizzle migrations in the Next.js repo own the schema.

Piece 7 is the skeleton: the claim loop, timings, retry, and a stage registry
with stub handlers. The real stage handlers (SH-*, LS-*) arrive in later pieces.
"""

__version__ = "0.1.0"
