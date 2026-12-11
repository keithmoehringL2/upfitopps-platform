import { Pool, neonConfig } from "@neondatabase/serverless";
import { drizzle, type NeonDatabase } from "drizzle-orm/neon-serverless";
import ws from "ws";
import * as prepSchema from "./prep-schema";

// Runtime client for the SEPARATE `prep` Neon database (data prep pipeline).
// Uses PREP_DATABASE_URL — never the platform's DATABASE_URL. The Next.js admin
// portal uses this to read runs/jobs and to create runs + jobs; the Python
// worker connects to PREP_DATABASE_URL directly. Migrations are run from this
// repo (db:migrate:prep), never by the worker.
if (typeof (globalThis as unknown as { WebSocket?: unknown }).WebSocket === "undefined") {
  neonConfig.webSocketConstructor = ws;
}

export type PrepDb = NeonDatabase<typeof prepSchema>;

let _prepDb: PrepDb | null = null;

// Lazy singleton so importing this module never throws at build/prerender time
// when PREP_DATABASE_URL is absent — it only fails when a query is issued.
export function getPrepDb(): PrepDb {
  if (_prepDb) return _prepDb;
  const connectionString = process.env.PREP_DATABASE_URL;
  if (!connectionString) {
    throw new Error(
      "PREP_DATABASE_URL is not set. Provision the separate `prep` Neon database and set it in .env.local (and in the worker/Vercel env).",
    );
  }
  const pool = new Pool({ connectionString });
  _prepDb = drizzle(pool, { schema: prepSchema });
  return _prepDb;
}
