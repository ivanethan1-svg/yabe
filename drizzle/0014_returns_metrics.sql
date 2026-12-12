ALTER TABLE "deal" ADD COLUMN "chargeback_opened_at" timestamp;--> statement-breakpoint
ALTER TABLE "deal" ADD COLUMN "chargeback_closed_at" timestamp;--> statement-breakpoint
ALTER TABLE "dispute" ADD COLUMN "fault" text;--> statement-breakpoint
-- Earlier chargebacks: the exact dates weren't kept, so use when the deal last changed (close enough for test data).
UPDATE "deal" SET "chargeback_opened_at" = "updated_at" WHERE "chargeback" IS NOT NULL AND "chargeback_opened_at" IS NULL;--> statement-breakpoint
UPDATE "deal" SET "chargeback_closed_at" = "updated_at" WHERE "chargeback" IN ('won', 'lost') AND "chargeback_closed_at" IS NULL;--> statement-breakpoint
-- Who was at fault on problems already settled, from what staff chose then.
UPDATE "dispute" SET "fault" = "return_paid_by" WHERE "decision" = 'return' AND "fault" IS NULL;--> statement-breakpoint
UPDATE "dispute" SET "fault" = CASE WHEN "seller_at_fault" THEN 'seller' ELSE 'none' END WHERE "decision" = 'buyer' AND "fault" IS NULL;
