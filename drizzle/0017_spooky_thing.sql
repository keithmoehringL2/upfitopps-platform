-- Hand-edited: drizzle-kit generated a drop/recreate of company_state, which
-- would fail the USING cast on existing 'cold' rows. Replaced with a
-- non-destructive RENAME VALUE that preserves every row (cold -> prospect).
ALTER TYPE "public"."company_state" RENAME VALUE 'cold' TO 'prospect';--> statement-breakpoint
ALTER TABLE "company" ALTER COLUMN "lifecycle_state" SET DEFAULT 'prospect';--> statement-breakpoint
ALTER TABLE "company" DROP COLUMN "legal_name";--> statement-breakpoint
ALTER TABLE "company" DROP COLUMN "industry_sub";
