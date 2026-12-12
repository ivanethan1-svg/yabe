CREATE TABLE "bid" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"listing_id" uuid NOT NULL,
	"seller_id" text NOT NULL,
	"cents" integer NOT NULL,
	"ship_from_zip" text NOT NULL,
	"shipping_cents" integer NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "deal" ADD COLUMN "bid_id" uuid;--> statement-breakpoint
ALTER TABLE "listing" ADD COLUMN "mode" text DEFAULT 'flat' NOT NULL;--> statement-breakpoint
ALTER TABLE "listing" ADD COLUMN "bidding_ends_at" timestamp;--> statement-breakpoint
ALTER TABLE "bid" ADD CONSTRAINT "bid_listing_id_listing_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listing"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bid" ADD CONSTRAINT "bid_seller_id_user_id_fk" FOREIGN KEY ("seller_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bid_listing_seller_idx" ON "bid" USING btree ("listing_id","seller_id");--> statement-breakpoint
CREATE INDEX "bid_seller_idx" ON "bid" USING btree ("seller_id");--> statement-breakpoint
ALTER TABLE "deal" ADD CONSTRAINT "deal_bid_id_bid_id_fk" FOREIGN KEY ("bid_id") REFERENCES "public"."bid"("id") ON DELETE no action ON UPDATE no action;