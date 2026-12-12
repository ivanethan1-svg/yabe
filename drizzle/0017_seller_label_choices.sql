ALTER TABLE "shipment" ADD COLUMN "label_print" text;--> statement-breakpoint
ALTER TABLE "shipment" ADD COLUMN "parcel" jsonb;--> statement-breakpoint
ALTER TABLE "shipment" ADD COLUMN "no_scan_reminded_at" timestamp;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "label_print" text;