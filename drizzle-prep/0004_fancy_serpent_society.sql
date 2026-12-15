ALTER TABLE "prep_contacts" ALTER COLUMN "company_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "prep_contacts" ADD COLUMN "source_record_id" uuid;--> statement-breakpoint
ALTER TABLE "prep_contacts" ADD CONSTRAINT "prep_contacts_source_record_id_prep_source_records_id_fk" FOREIGN KEY ("source_record_id") REFERENCES "public"."prep_source_records"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "prep_contacts_source_record_idx" ON "prep_contacts" USING btree ("source_record_id");