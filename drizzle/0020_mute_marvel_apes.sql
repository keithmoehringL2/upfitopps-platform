CREATE TYPE "public"."lead_source" AS ENUM('local_search', 'vio', 'customer_data');--> statement-breakpoint
ALTER TABLE "company" ADD COLUMN "lead_source" "lead_source" DEFAULT 'customer_data' NOT NULL;--> statement-breakpoint
-- Backfill: companies attributed to a manufacturer (VIO) program came from VIO;
-- everything else already in the platform is the distributor's own data.
UPDATE "company" SET "lead_source" = 'vio' WHERE "source_program_id" IS NOT NULL;
