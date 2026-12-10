CREATE TABLE "money_entry" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"kind" text NOT NULL,
	"deal_id" uuid,
	"stripe_id" text,
	"stripe_cents" integer NOT NULL,
	"lines" jsonb NOT NULL,
	"memo" text NOT NULL,
	"occurred_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "money_entry_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "money_issue" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"message" text NOT NULL,
	"deal_id" uuid,
	"stripe_id" text,
	"found_at" timestamp DEFAULT now() NOT NULL,
	"resolved_at" timestamp,
	"resolved_by_id" text,
	"resolution" text,
	CONSTRAINT "money_issue_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "money_sync" (
	"id" serial PRIMARY KEY NOT NULL,
	"started_at" timestamp DEFAULT now() NOT NULL,
	"finished_at" timestamp,
	"covered_to" timestamp,
	"recorded" integer DEFAULT 0 NOT NULL,
	"issues" integer DEFAULT 0 NOT NULL,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "staff_action" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"staff_id" text NOT NULL,
	"action" text NOT NULL,
	"target_type" text,
	"target_id" text,
	"details" jsonb,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stripe_event" (
	"id" text PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"received_at" timestamp DEFAULT now() NOT NULL,
	"processed_at" timestamp,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text
);
--> statement-breakpoint
ALTER TABLE "money_issue" ADD CONSTRAINT "money_issue_resolved_by_id_user_id_fk" FOREIGN KEY ("resolved_by_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_action" ADD CONSTRAINT "staff_action_staff_id_user_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "money_entry_occurred_idx" ON "money_entry" USING btree ("occurred_at");--> statement-breakpoint
CREATE INDEX "money_entry_deal_idx" ON "money_entry" USING btree ("deal_id");--> statement-breakpoint
CREATE INDEX "money_issue_open_idx" ON "money_issue" USING btree ("resolved_at","found_at");--> statement-breakpoint
CREATE INDEX "staff_action_created_idx" ON "staff_action" USING btree ("created_at");