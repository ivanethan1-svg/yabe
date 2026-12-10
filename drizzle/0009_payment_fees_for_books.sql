ALTER TABLE "payment" ADD COLUMN "seller_fee_cents" integer;--> statement-breakpoint
ALTER TABLE "payment" ADD COLUMN "stripe_fee_cents" integer;