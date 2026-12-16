ALTER TABLE "prep_companies" ADD COLUMN "owner_email" text;--> statement-breakpoint
ALTER TABLE "prep_companies" ADD COLUMN "program_code" text;--> statement-breakpoint
ALTER TABLE "prep_source_records" ADD COLUMN "owner_email" text;--> statement-breakpoint
ALTER TABLE "prep_source_records" ADD COLUMN "program_code" text;--> statement-breakpoint
ALTER TABLE "prep_source_records" ADD COLUMN "secondary_values" jsonb;