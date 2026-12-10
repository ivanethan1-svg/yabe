-- Written to be safe to run twice: a preview deploy of this branch may already have
-- created these on the shared database under an earlier migration name.
DO $$ BEGIN CREATE TYPE "public"."case_status" AS ENUM('new', 'escalated', 'dismissed', 'actioned'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."listing_screening" AS ENUM('pending', 'clear', 'held'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."report_target" AS ENUM('listing', 'member', 'message'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ai_check" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"case_id" uuid,
	"target_id" text,
	"model" text NOT NULL,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"cost_usd" numeric(12, 6) DEFAULT '0' NOT NULL,
	"verdict" text,
	"error" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "app_setting" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_by_id" text,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "report" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"case_id" uuid NOT NULL,
	"reporter_id" text NOT NULL,
	"target_type" "report_target" NOT NULL,
	"target_id" text NOT NULL,
	"reason" text NOT NULL,
	"note" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "report_case" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"target_type" "report_target" NOT NULL,
	"target_id" text NOT NULL,
	"subject_user_id" text,
	"listing_id" uuid,
	"deal_id" uuid,
	"source" text NOT NULL,
	"status" "case_status" DEFAULT 'new' NOT NULL,
	"urgent" boolean DEFAULT false NOT NULL,
	"ai_verdict" text,
	"ai_category" text,
	"ai_reason" text,
	"ai_model" text,
	"dismissed_by_ai" boolean DEFAULT false NOT NULL,
	"reopened_at" timestamp,
	"decision" text,
	"decision_note" text,
	"decided_by_id" text,
	"decided_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "staff_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"staff_id" text,
	"action" text NOT NULL,
	"detail" text NOT NULL,
	"member_id" text,
	"case_id" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "listing" ADD COLUMN IF NOT EXISTS "screening" "listing_screening" DEFAULT 'clear' NOT NULL;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "ai_check" ADD CONSTRAINT "ai_check_case_id_report_case_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."report_case"("id") ON DELETE set null ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "app_setting" ADD CONSTRAINT "app_setting_updated_by_id_user_id_fk" FOREIGN KEY ("updated_by_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "report" ADD CONSTRAINT "report_case_id_report_case_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."report_case"("id") ON DELETE cascade ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "report" ADD CONSTRAINT "report_reporter_id_user_id_fk" FOREIGN KEY ("reporter_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "report_case" ADD CONSTRAINT "report_case_subject_user_id_user_id_fk" FOREIGN KEY ("subject_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "report_case" ADD CONSTRAINT "report_case_listing_id_listing_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listing"("id") ON DELETE cascade ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "report_case" ADD CONSTRAINT "report_case_deal_id_deal_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deal"("id") ON DELETE cascade ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "report_case" ADD CONSTRAINT "report_case_decided_by_id_user_id_fk" FOREIGN KEY ("decided_by_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "staff_log" ADD CONSTRAINT "staff_log_staff_id_user_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "staff_log" ADD CONSTRAINT "staff_log_member_id_user_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "staff_log" ADD CONSTRAINT "staff_log_case_id_report_case_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."report_case"("id") ON DELETE set null ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_check_created_idx" ON "ai_check" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "report_once_idx" ON "report" USING btree ("reporter_id","target_type","target_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "report_case_idx" ON "report" USING btree ("case_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "report_created_idx" ON "report" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "report_case_status_idx" ON "report_case" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "report_case_target_idx" ON "report_case" USING btree ("target_type","target_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "report_case_subject_idx" ON "report_case" USING btree ("subject_user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "report_case_deal_idx" ON "report_case" USING btree ("deal_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "report_case_one_open_idx" ON "report_case" USING btree ("target_type","target_id") WHERE status in ('new', 'escalated');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "staff_log_created_idx" ON "staff_log" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "staff_log_member_idx" ON "staff_log" USING btree ("member_id");