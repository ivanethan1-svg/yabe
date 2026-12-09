CREATE TYPE "public"."dispute_status" AS ENUM('open', 'resolved');--> statement-breakpoint
CREATE TYPE "public"."payment_status" AS ENUM('pending', 'succeeded', 'expired', 'refunded');--> statement-breakpoint
CREATE TABLE "dispute" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"deal_id" uuid NOT NULL,
	"opened_by_id" text NOT NULL,
	"reason" text NOT NULL,
	"status" "dispute_status" DEFAULT 'open' NOT NULL,
	"outcome" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"resolved_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "payment" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"deal_id" uuid NOT NULL,
	"checkout_session_id" text NOT NULL,
	"payment_intent_id" text,
	"charge_id" text,
	"item_cents" integer NOT NULL,
	"shipping_cents" integer NOT NULL,
	"protection_cents" integer NOT NULL,
	"total_cents" integer NOT NULL,
	"status" "payment_status" DEFAULT 'pending' NOT NULL,
	"transfer_id" text,
	"payout_cents" integer,
	"refund_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "payment_checkout_session_id_unique" UNIQUE("checkout_session_id")
);
--> statement-breakpoint
ALTER TABLE "deal" ADD COLUMN "shipping_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "deal" ADD COLUMN "paid_at" timestamp;--> statement-breakpoint
ALTER TABLE "deal" ADD COLUMN "shipped_at" timestamp;--> statement-breakpoint
ALTER TABLE "deal" ADD COLUMN "carrier" text;--> statement-breakpoint
ALTER TABLE "deal" ADD COLUMN "tracking_number" text;--> statement-breakpoint
ALTER TABLE "deal" ADD COLUMN "delivered_at" timestamp;--> statement-breakpoint
ALTER TABLE "deal" ADD COLUMN "completed_at" timestamp;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "stripe_account_id" text;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "payouts_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "dispute" ADD CONSTRAINT "dispute_deal_id_deal_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deal"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispute" ADD CONSTRAINT "dispute_opened_by_id_user_id_fk" FOREIGN KEY ("opened_by_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment" ADD CONSTRAINT "payment_deal_id_deal_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deal"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "dispute_deal_idx" ON "dispute" USING btree ("deal_id");--> statement-breakpoint
CREATE INDEX "payment_deal_idx" ON "payment" USING btree ("deal_id");--> statement-breakpoint
ALTER TABLE "user" ADD CONSTRAINT "user_stripe_account_id_unique" UNIQUE("stripe_account_id");