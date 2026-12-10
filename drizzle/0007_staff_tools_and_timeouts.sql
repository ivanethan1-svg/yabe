ALTER TYPE "public"."deal_stage" ADD VALUE 'returning' BEFORE 'completed';--> statement-breakpoint
ALTER TABLE "deal" ADD COLUMN "lost_flagged_at" timestamp;--> statement-breakpoint
ALTER TABLE "deal" ADD COLUMN "payout_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "deal" ADD COLUMN "chargeback" text;--> statement-breakpoint
ALTER TABLE "dispute" ADD COLUMN "refund_cents" integer;--> statement-breakpoint
ALTER TABLE "dispute" ADD COLUMN "return_paid_by" text;--> statement-breakpoint
ALTER TABLE "payment" ADD COLUMN "refunded_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "shipment" ADD COLUMN "is_return" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "suspended_at" timestamp;--> statement-breakpoint
UPDATE "payment" SET "refunded_cents" = "total_cents" WHERE "status" = 'refunded';