ALTER TABLE "prep_companies" ADD COLUMN "fleet_text" text;--> statement-breakpoint
ALTER TABLE "prep_source_files" ADD COLUMN "content" text;--> statement-breakpoint
ALTER TABLE "prep_source_records" ADD COLUMN "fleet_text" text;--> statement-breakpoint
ALTER TABLE "prep_source_records" ADD COLUMN "name_truncated" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "prep_source_records" ADD COLUMN "entity_flag" text;--> statement-breakpoint
ALTER TABLE "prep_source_records" ADD COLUMN "industry_status" text;