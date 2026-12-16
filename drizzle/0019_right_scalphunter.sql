ALTER TABLE "company" ADD COLUMN "converted_at" timestamp with time zone;--> statement-breakpoint
-- Backfill: customers that already have a won opportunity are treated as
-- converted on their earliest won close date. (Best available signal — before
-- this column, a won opp was the only in-app path from prospect to customer.)
UPDATE "company" c SET "converted_at" = w.first_won
FROM (
  SELECT "company_id", min(coalesce("close_date"::timestamptz, "updated_at")) AS first_won
  FROM "opportunity" WHERE "status" = 'won' GROUP BY "company_id"
) w
WHERE w."company_id" = c."id" AND c."lifecycle_state" = 'customer' AND c."converted_at" IS NULL;
