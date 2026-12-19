ALTER TABLE "agent_events" ADD COLUMN "turn_id" uuid;--> statement-breakpoint
ALTER TABLE "shared_lessons" ADD COLUMN "answer" text;--> statement-breakpoint
CREATE INDEX "agent_events_turn_idx" ON "agent_events" USING btree ("turn_id");