CREATE TABLE "seller_charge" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seller_id" text NOT NULL,
	"deal_id" uuid NOT NULL,
	"amount_cents" integer NOT NULL,
	"collected_cents" integer DEFAULT 0 NOT NULL,
	"reason" text NOT NULL,
	"waived_at" timestamp,
	"waived_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"settled_at" timestamp,
	CONSTRAINT "seller_charge_deal_id_unique" UNIQUE("deal_id")
);
--> statement-breakpoint
CREATE TABLE "seller_charge_collection" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"charge_id" uuid NOT NULL,
	"payout_deal_id" uuid NOT NULL,
	"amount_cents" integer NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "dispute" ADD COLUMN "seller_at_fault" boolean;--> statement-breakpoint
ALTER TABLE "seller_charge" ADD CONSTRAINT "seller_charge_seller_id_user_id_fk" FOREIGN KEY ("seller_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seller_charge" ADD CONSTRAINT "seller_charge_deal_id_deal_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deal"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seller_charge" ADD CONSTRAINT "seller_charge_waived_by_id_user_id_fk" FOREIGN KEY ("waived_by_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seller_charge_collection" ADD CONSTRAINT "seller_charge_collection_charge_id_seller_charge_id_fk" FOREIGN KEY ("charge_id") REFERENCES "public"."seller_charge"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seller_charge_collection" ADD CONSTRAINT "seller_charge_collection_payout_deal_id_deal_id_fk" FOREIGN KEY ("payout_deal_id") REFERENCES "public"."deal"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "seller_charge_seller_idx" ON "seller_charge" USING btree ("seller_id","settled_at");--> statement-breakpoint
CREATE INDEX "seller_charge_collection_deal_idx" ON "seller_charge_collection" USING btree ("payout_deal_id");