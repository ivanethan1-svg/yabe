ALTER TABLE "deal" ADD COLUMN "chargeback_dispute_id" text;--> statement-breakpoint
ALTER TABLE "deal" ADD COLUMN "chargeback_outcome" text;--> statement-breakpoint
ALTER TABLE "deal" ADD COLUMN "chargeback_recovered_cents" integer;--> statement-breakpoint
ALTER TABLE "deal" ADD COLUMN "receipt_confirmed_at" timestamp;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "paid_sales" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- Sellers who were already paid before this keep their place: count their paid sales.
UPDATE "user" SET "paid_sales" = (SELECT count(*) FROM "deal" WHERE "deal"."seller_id" = "user"."id" AND "deal"."stage" = 'completed');
