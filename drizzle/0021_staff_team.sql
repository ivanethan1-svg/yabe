CREATE TABLE "staff_member" (
	"email" text PRIMARY KEY NOT NULL,
	"role" text NOT NULL,
	"invited_by_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "staff_member" ADD CONSTRAINT "staff_member_invited_by_id_user_id_fk" FOREIGN KEY ("invited_by_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;