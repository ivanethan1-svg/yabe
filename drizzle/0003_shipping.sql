CREATE TABLE "shipment" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"deal_id" uuid NOT NULL,
	"shippo_transaction_id" text,
	"carrier" text NOT NULL,
	"service" text,
	"tracking_number" text NOT NULL,
	"tracking_url" text,
	"label_cost_cents" integer,
	"signature_required" boolean DEFAULT false NOT NULL,
	"tracking_status" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "shipment_shippo_transaction_id_unique" UNIQUE("shippo_transaction_id")
);
--> statement-breakpoint
ALTER TABLE "deal" ADD COLUMN "ship_from_zip" text;--> statement-breakpoint
ALTER TABLE "deal" ADD COLUMN "ship_to" jsonb;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "ship_from" jsonb;--> statement-breakpoint
ALTER TABLE "shipment" ADD CONSTRAINT "shipment_deal_id_deal_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deal"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "shipment_deal_idx" ON "shipment" USING btree ("deal_id");--> statement-breakpoint
CREATE INDEX "shipment_tracking_idx" ON "shipment" USING btree ("tracking_number");