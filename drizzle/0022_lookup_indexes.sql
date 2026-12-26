CREATE INDEX "deal_stage_idx" ON "deal" USING btree ("stage");--> statement-breakpoint
CREATE INDEX "payment_intent_idx" ON "payment" USING btree ("payment_intent_id");--> statement-breakpoint
CREATE INDEX "payment_charge_idx" ON "payment" USING btree ("charge_id");