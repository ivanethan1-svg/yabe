CREATE TABLE "listing_view" (
	"listing_id" uuid NOT NULL,
	"viewer_id" text NOT NULL,
	"views" integer DEFAULT 1 NOT NULL,
	"first_seen_at" timestamp DEFAULT now() NOT NULL,
	"last_seen_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "listing_view_listing_id_viewer_id_pk" PRIMARY KEY("listing_id","viewer_id")
);
--> statement-breakpoint
CREATE TABLE "price_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"listing_id" uuid NOT NULL,
	"deal_id" uuid,
	"actor_id" text,
	"kind" text NOT NULL,
	"cents" integer,
	"reason" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "listing" ADD COLUMN "brand" text;--> statement-breakpoint
ALTER TABLE "listing_view" ADD CONSTRAINT "listing_view_listing_id_listing_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listing"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listing_view" ADD CONSTRAINT "listing_view_viewer_id_user_id_fk" FOREIGN KEY ("viewer_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_event" ADD CONSTRAINT "price_event_listing_id_listing_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listing"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_event" ADD CONSTRAINT "price_event_deal_id_deal_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deal"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_event" ADD CONSTRAINT "price_event_actor_id_user_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "price_event_listing_idx" ON "price_event" USING btree ("listing_id","created_at");--> statement-breakpoint
CREATE INDEX "price_event_kind_idx" ON "price_event" USING btree ("kind","created_at");--> statement-breakpoint
-- Start the price history from what's already on record: every post at its price, and every
-- seller accept at the post's price. Earlier counter-offers weren't kept, so they can't be added.
INSERT INTO "price_event" ("listing_id", "actor_id", "kind", "cents", "created_at")
  SELECT "id", "buyer_id", 'posted', "price_cents", "created_at" FROM "listing";--> statement-breakpoint
INSERT INTO "price_event" ("listing_id", "deal_id", "actor_id", "kind", "cents", "created_at")
  SELECT d."listing_id", d."id", d."seller_id", 'accepted', l."price_cents", d."created_at"
  FROM "deal" d JOIN "listing" l ON l."id" = d."listing_id";
