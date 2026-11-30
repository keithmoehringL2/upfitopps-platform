CREATE TABLE "manager_message" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"distributor_id" uuid NOT NULL,
	"created_by_user_id" uuid,
	"title" text,
	"body" text NOT NULL,
	"start_date" date,
	"end_date" date,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "manager_message_dismissal" (
	"message_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"dismissed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "manager_message" ADD CONSTRAINT "manager_message_distributor_id_distributor_id_fk" FOREIGN KEY ("distributor_id") REFERENCES "public"."distributor"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manager_message" ADD CONSTRAINT "manager_message_created_by_user_id_app_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manager_message_dismissal" ADD CONSTRAINT "manager_message_dismissal_message_id_manager_message_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."manager_message"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manager_message_dismissal" ADD CONSTRAINT "manager_message_dismissal_user_id_app_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "manager_message_distributor_active_idx" ON "manager_message" USING btree ("distributor_id","active");--> statement-breakpoint
CREATE UNIQUE INDEX "message_dismissal_uq" ON "manager_message_dismissal" USING btree ("message_id","user_id");--> statement-breakpoint
CREATE INDEX "message_dismissal_user_idx" ON "manager_message_dismissal" USING btree ("user_id");