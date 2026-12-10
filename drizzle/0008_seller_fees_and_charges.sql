CREATE TABLE "seller_charge" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seller_id" text NOT NULL,
	"deal_id" uuid NOT NULL,
	"cents" integer NOT NULL,
	"reason" text NOT NULL,
	"recovered_cents" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "payment" ADD COLUMN "stripe_fee_cents" integer;--> statement-breakpoint
ALTER TABLE "payment" ADD COLUMN "seller_fee_cents" integer;--> statement-breakpoint
ALTER TABLE "payment" ADD COLUMN "deducted_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "seller_charge" ADD CONSTRAINT "seller_charge_seller_id_user_id_fk" FOREIGN KEY ("seller_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seller_charge" ADD CONSTRAINT "seller_charge_deal_id_deal_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deal"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "seller_charge_seller_idx" ON "seller_charge" USING btree ("seller_id");--> statement-breakpoint
CREATE UNIQUE INDEX "seller_charge_deal_idx" ON "seller_charge" USING btree ("deal_id");