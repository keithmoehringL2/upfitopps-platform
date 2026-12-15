import { defineConfig } from "drizzle-kit";

// Second Drizzle pipe, for the SEPARATE `prep` Neon database (data prep
// pipeline). Kept fully apart from the platform's drizzle.config.ts so the two
// migration histories never mix. `generate` reads only the schema (no DB);
// `migrate`/`studio` use PREP_DATABASE_URL (distinct dev vs prod — see INF-1).
export default defineConfig({
  schema: "./lib/db/prep-schema.ts",
  out: "./drizzle-prep",
  dialect: "postgresql",
  dbCredentials: {
    url: process.env.PREP_DATABASE_URL ?? "",
  },
  verbose: true,
  strict: true,
});
