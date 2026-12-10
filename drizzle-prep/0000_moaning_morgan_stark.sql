CREATE TYPE "public"."prep_company_state" AS ENUM('in_progress', 'ready', 'exported', 'held');--> statement-breakpoint
CREATE TYPE "public"."prep_decision_type" AS ENUM('match', 'no_match', 'correction', 'exclude', 'same_as');--> statement-breakpoint
CREATE TYPE "public"."prep_field_source" AS ENUM('platform', 'client', 'vio', 'places', 'address_check', 'website', 'website_ai', 'manual');--> statement-breakpoint
CREATE TYPE "public"."prep_input_label" AS ENUM('platform', 'client', 'local_search', 'vio');--> statement-breakpoint
CREATE TYPE "public"."prep_job_status" AS ENUM('pending', 'claimed', 'running', 'done', 'failed');--> statement-breakpoint
CREATE TYPE "public"."prep_review_queue" AS ENUM('M1', 'M2', 'M3', 'M4', 'M5', 'M6');--> statement-breakpoint
CREATE TYPE "public"."prep_review_status" AS ENUM('open', 'resolved', 'skipped');--> statement-breakpoint
CREATE TYPE "public"."prep_run_status" AS ENUM('pending', 'running', 'review', 'complete', 'failed', 'canceled');--> statement-breakpoint
CREATE TYPE "public"."prep_source_file_kind" AS ENUM('client', 'vio', 'platform_export', 'import_ready');--> statement-breakpoint
CREATE TYPE "public"."prep_tool" AS ENUM('client', 'local_search', 'vio', 'merge');--> statement-breakpoint
CREATE TABLE "prep_ai_calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid,
	"company_id" uuid,
	"purpose" text,
	"model" text,
	"tokens" integer,
	"cost" double precision,
	"result" jsonb,
	"called_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prep_companies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"distributor_id" uuid NOT NULL,
	"name" text,
	"address" text,
	"city" text,
	"state" text,
	"zip5" text,
	"phone" text,
	"website" text,
	"root_domain" text,
	"place_id" text,
	"lat" double precision,
	"lng" double precision,
	"industry" text,
	"total_vehicles" integer,
	"truck_count" integer,
	"van_count" integer,
	"status" text,
	"owner_id" uuid,
	"source_program_id" uuid,
	"excluded_from_cohort" boolean DEFAULT false NOT NULL,
	"identity_status" text,
	"priority_score" integer,
	"priority_signals" jsonb,
	"priority_explanation" text,
	"pipeline_state" "prep_company_state" DEFAULT 'in_progress' NOT NULL,
	"hold_reason" text,
	"settings_version_id" uuid,
	"locked" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prep_company_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"source_record_id" uuid NOT NULL,
	"score" double precision,
	"signals" jsonb,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prep_contacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"first_name" text,
	"last_name" text,
	"title" text,
	"email" text,
	"phone" text,
	"role_category" text,
	"current_status" text,
	"source" text,
	"is_suggested_decision_maker" boolean DEFAULT false NOT NULL,
	"evidence_url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prep_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"distributor_id" uuid NOT NULL,
	"type" "prep_decision_type" NOT NULL,
	"subject_ids" jsonb,
	"field" text,
	"value" text,
	"reason_code" text,
	"decided_by" uuid,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prep_export_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"distributor_id" uuid NOT NULL,
	"filter" jsonb,
	"record_count" integer,
	"checks_result" jsonb,
	"files" jsonb,
	"exported_by" uuid,
	"exported_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prep_export_rows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"batch_id" uuid NOT NULL,
	"company_id" uuid,
	"row" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prep_field_values" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"field" text NOT NULL,
	"value" text,
	"source" "prep_field_source" NOT NULL,
	"collected_at" timestamp with time zone,
	"selected" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prep_free_mail_domains" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"settings_version_id" uuid NOT NULL,
	"domain" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prep_header_synonyms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"settings_version_id" uuid NOT NULL,
	"field" text NOT NULL,
	"synonym" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prep_industries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"settings_version_id" uuid NOT NULL,
	"name" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prep_industry_keywords" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"settings_version_id" uuid NOT NULL,
	"industry" text NOT NULL,
	"keyword" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prep_job_timings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"job_id" uuid,
	"stage" text NOT NULL,
	"record_count" integer,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prep_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"stage" text NOT NULL,
	"batch_key" text,
	"status" "prep_job_status" DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"payload" jsonb,
	"error" text,
	"claimed_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"record_count" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prep_mapping_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"distributor_id" uuid NOT NULL,
	"kind" "prep_source_file_kind" NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"column_map" jsonb NOT NULL,
	"status_map" jsonb,
	"owner_map" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prep_merge_inputs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"merge_run_id" uuid NOT NULL,
	"input_run_id" uuid,
	"source_file_id" uuid,
	"label" "prep_input_label" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prep_name_words" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"settings_version_id" uuid NOT NULL,
	"word" text NOT NULL,
	"expansion" text
);
--> statement-breakpoint
CREATE TABLE "prep_page_keywords" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"settings_version_id" uuid NOT NULL,
	"page_type" text NOT NULL,
	"keyword" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prep_place_type_mappings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"settings_version_id" uuid NOT NULL,
	"place_type" text NOT NULL,
	"industry" text
);
--> statement-breakpoint
CREATE TABLE "prep_raw_rows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_file_id" uuid NOT NULL,
	"row_number" integer NOT NULL,
	"data" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prep_review_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"distributor_id" uuid NOT NULL,
	"queue" "prep_review_queue" NOT NULL,
	"company_ids" jsonb,
	"payload" jsonb,
	"status" "prep_review_status" DEFAULT 'open' NOT NULL,
	"resolved_by" uuid,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prep_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"distributor_id" uuid NOT NULL,
	"tool" "prep_tool" NOT NULL,
	"status" "prep_run_status" DEFAULT 'pending' NOT NULL,
	"selected_industries" jsonb,
	"center_lat" double precision,
	"center_lng" double precision,
	"radius_meters" integer,
	"settings_version_id" uuid,
	"started_by" uuid,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prep_search_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"keyword" text,
	"area" text,
	"round" integer,
	"results_count" integer,
	"new_place_ids" integer,
	"run_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prep_service_lists" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"settings_version_id" uuid NOT NULL,
	"industry" text NOT NULL,
	"service" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prep_settings_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version" integer NOT NULL,
	"label" text,
	"data" jsonb NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prep_shared_identifiers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"distributor_id" uuid,
	"kind" text NOT NULL,
	"value" text NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prep_sic_mappings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"settings_version_id" uuid NOT NULL,
	"sic" text NOT NULL,
	"industry" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prep_source_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid,
	"distributor_id" uuid NOT NULL,
	"kind" "prep_source_file_kind" NOT NULL,
	"storage_path" text,
	"filename" text,
	"row_count" integer,
	"mapping_template_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prep_source_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"distributor_id" uuid NOT NULL,
	"label" "prep_input_label",
	"company_id_in" text,
	"name" text,
	"street" text,
	"unit" text,
	"city" text,
	"state" text,
	"zip5" text,
	"phone" text,
	"website" text,
	"root_domain" text,
	"website_status" text,
	"place_id" text,
	"lat" double precision,
	"lng" double precision,
	"industry" text,
	"rdi" text,
	"multi_unit" boolean,
	"status" text,
	"owner_id" uuid,
	"total_vehicles" integer,
	"truck_count" integer,
	"van_count" integer,
	"source_program_id" uuid,
	"sic" text,
	"review_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prep_web_pages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"root_domain" text NOT NULL,
	"url" text NOT NULL,
	"page_type" text,
	"fetched_at" timestamp with time zone,
	"content_hash" text,
	"storage_path" text,
	"rendered" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "prep_ai_calls" ADD CONSTRAINT "prep_ai_calls_run_id_prep_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."prep_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_ai_calls" ADD CONSTRAINT "prep_ai_calls_company_id_prep_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."prep_companies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_companies" ADD CONSTRAINT "prep_companies_run_id_prep_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."prep_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_company_links" ADD CONSTRAINT "prep_company_links_company_id_prep_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."prep_companies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_company_links" ADD CONSTRAINT "prep_company_links_source_record_id_prep_source_records_id_fk" FOREIGN KEY ("source_record_id") REFERENCES "public"."prep_source_records"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_contacts" ADD CONSTRAINT "prep_contacts_company_id_prep_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."prep_companies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_export_batches" ADD CONSTRAINT "prep_export_batches_run_id_prep_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."prep_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_export_rows" ADD CONSTRAINT "prep_export_rows_batch_id_prep_export_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."prep_export_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_export_rows" ADD CONSTRAINT "prep_export_rows_company_id_prep_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."prep_companies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_field_values" ADD CONSTRAINT "prep_field_values_company_id_prep_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."prep_companies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_free_mail_domains" ADD CONSTRAINT "prep_free_mail_domains_settings_version_id_prep_settings_versions_id_fk" FOREIGN KEY ("settings_version_id") REFERENCES "public"."prep_settings_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_header_synonyms" ADD CONSTRAINT "prep_header_synonyms_settings_version_id_prep_settings_versions_id_fk" FOREIGN KEY ("settings_version_id") REFERENCES "public"."prep_settings_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_industries" ADD CONSTRAINT "prep_industries_settings_version_id_prep_settings_versions_id_fk" FOREIGN KEY ("settings_version_id") REFERENCES "public"."prep_settings_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_industry_keywords" ADD CONSTRAINT "prep_industry_keywords_settings_version_id_prep_settings_versions_id_fk" FOREIGN KEY ("settings_version_id") REFERENCES "public"."prep_settings_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_job_timings" ADD CONSTRAINT "prep_job_timings_run_id_prep_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."prep_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_job_timings" ADD CONSTRAINT "prep_job_timings_job_id_prep_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."prep_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_jobs" ADD CONSTRAINT "prep_jobs_run_id_prep_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."prep_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_merge_inputs" ADD CONSTRAINT "prep_merge_inputs_merge_run_id_prep_runs_id_fk" FOREIGN KEY ("merge_run_id") REFERENCES "public"."prep_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_merge_inputs" ADD CONSTRAINT "prep_merge_inputs_input_run_id_prep_runs_id_fk" FOREIGN KEY ("input_run_id") REFERENCES "public"."prep_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_merge_inputs" ADD CONSTRAINT "prep_merge_inputs_source_file_id_prep_source_files_id_fk" FOREIGN KEY ("source_file_id") REFERENCES "public"."prep_source_files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_name_words" ADD CONSTRAINT "prep_name_words_settings_version_id_prep_settings_versions_id_fk" FOREIGN KEY ("settings_version_id") REFERENCES "public"."prep_settings_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_page_keywords" ADD CONSTRAINT "prep_page_keywords_settings_version_id_prep_settings_versions_id_fk" FOREIGN KEY ("settings_version_id") REFERENCES "public"."prep_settings_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_place_type_mappings" ADD CONSTRAINT "prep_place_type_mappings_settings_version_id_prep_settings_versions_id_fk" FOREIGN KEY ("settings_version_id") REFERENCES "public"."prep_settings_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_raw_rows" ADD CONSTRAINT "prep_raw_rows_source_file_id_prep_source_files_id_fk" FOREIGN KEY ("source_file_id") REFERENCES "public"."prep_source_files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_review_items" ADD CONSTRAINT "prep_review_items_run_id_prep_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."prep_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_search_log" ADD CONSTRAINT "prep_search_log_run_id_prep_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."prep_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_service_lists" ADD CONSTRAINT "prep_service_lists_settings_version_id_prep_settings_versions_id_fk" FOREIGN KEY ("settings_version_id") REFERENCES "public"."prep_settings_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_sic_mappings" ADD CONSTRAINT "prep_sic_mappings_settings_version_id_prep_settings_versions_id_fk" FOREIGN KEY ("settings_version_id") REFERENCES "public"."prep_settings_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_source_files" ADD CONSTRAINT "prep_source_files_run_id_prep_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."prep_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_source_records" ADD CONSTRAINT "prep_source_records_run_id_prep_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."prep_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "prep_ai_calls_run_idx" ON "prep_ai_calls" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "prep_companies_run_idx" ON "prep_companies" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "prep_companies_distributor_idx" ON "prep_companies" USING btree ("distributor_id");--> statement-breakpoint
CREATE INDEX "prep_company_links_company_idx" ON "prep_company_links" USING btree ("company_id");--> statement-breakpoint
CREATE INDEX "prep_contacts_company_idx" ON "prep_contacts" USING btree ("company_id");--> statement-breakpoint
CREATE INDEX "prep_decisions_distributor_idx" ON "prep_decisions" USING btree ("distributor_id");--> statement-breakpoint
CREATE INDEX "prep_export_batches_run_idx" ON "prep_export_batches" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "prep_export_rows_batch_idx" ON "prep_export_rows" USING btree ("batch_id");--> statement-breakpoint
CREATE INDEX "prep_field_values_company_idx" ON "prep_field_values" USING btree ("company_id");--> statement-breakpoint
CREATE INDEX "prep_free_mail_domains_version_idx" ON "prep_free_mail_domains" USING btree ("settings_version_id");--> statement-breakpoint
CREATE INDEX "prep_header_synonyms_version_idx" ON "prep_header_synonyms" USING btree ("settings_version_id");--> statement-breakpoint
CREATE INDEX "prep_industries_version_idx" ON "prep_industries" USING btree ("settings_version_id");--> statement-breakpoint
CREATE INDEX "prep_industry_keywords_version_idx" ON "prep_industry_keywords" USING btree ("settings_version_id");--> statement-breakpoint
CREATE INDEX "prep_job_timings_run_idx" ON "prep_job_timings" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "prep_jobs_claim_idx" ON "prep_jobs" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "prep_jobs_run_idx" ON "prep_jobs" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "prep_mapping_templates_distributor_idx" ON "prep_mapping_templates" USING btree ("distributor_id");--> statement-breakpoint
CREATE INDEX "prep_name_words_version_idx" ON "prep_name_words" USING btree ("settings_version_id");--> statement-breakpoint
CREATE INDEX "prep_page_keywords_version_idx" ON "prep_page_keywords" USING btree ("settings_version_id");--> statement-breakpoint
CREATE INDEX "prep_place_type_mappings_version_idx" ON "prep_place_type_mappings" USING btree ("settings_version_id");--> statement-breakpoint
CREATE INDEX "prep_raw_rows_file_idx" ON "prep_raw_rows" USING btree ("source_file_id");--> statement-breakpoint
CREATE INDEX "prep_review_items_run_queue_idx" ON "prep_review_items" USING btree ("run_id","queue");--> statement-breakpoint
CREATE INDEX "prep_review_items_status_idx" ON "prep_review_items" USING btree ("status");--> statement-breakpoint
CREATE INDEX "prep_runs_distributor_idx" ON "prep_runs" USING btree ("distributor_id");--> statement-breakpoint
CREATE INDEX "prep_runs_status_idx" ON "prep_runs" USING btree ("status");--> statement-breakpoint
CREATE INDEX "prep_search_log_run_idx" ON "prep_search_log" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "prep_service_lists_version_idx" ON "prep_service_lists" USING btree ("settings_version_id");--> statement-breakpoint
CREATE INDEX "prep_shared_identifiers_value_idx" ON "prep_shared_identifiers" USING btree ("value");--> statement-breakpoint
CREATE INDEX "prep_sic_mappings_version_idx" ON "prep_sic_mappings" USING btree ("settings_version_id");--> statement-breakpoint
CREATE INDEX "prep_source_files_run_idx" ON "prep_source_files" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "prep_source_records_run_idx" ON "prep_source_records" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "prep_source_records_distributor_idx" ON "prep_source_records" USING btree ("distributor_id");--> statement-breakpoint
CREATE UNIQUE INDEX "prep_web_pages_url_uq" ON "prep_web_pages" USING btree ("url");--> statement-breakpoint
CREATE INDEX "prep_web_pages_domain_idx" ON "prep_web_pages" USING btree ("root_domain");