ALTER TABLE "academy_attempts" DROP CONSTRAINT "academy_attempts_agent_id_agents_id_fk";
--> statement-breakpoint
ALTER TABLE "agent_errors" DROP CONSTRAINT "agent_errors_agent_id_agents_id_fk";
--> statement-breakpoint
ALTER TABLE "agent_errors" DROP CONSTRAINT "agent_errors_confirmed_by_users_id_fk";
--> statement-breakpoint
ALTER TABLE "agent_events" DROP CONSTRAINT "agent_events_agent_id_agents_id_fk";
--> statement-breakpoint
ALTER TABLE "agent_events" DROP CONSTRAINT "agent_events_target_id_agents_id_fk";
--> statement-breakpoint
ALTER TABLE "daily_reviews" DROP CONSTRAINT "daily_reviews_retired_id_agents_id_fk";
--> statement-breakpoint
ALTER TABLE "daily_reviews" DROP CONSTRAINT "daily_reviews_successor_id_agents_id_fk";
--> statement-breakpoint
ALTER TABLE "academy_attempts" ADD CONSTRAINT "academy_attempts_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_errors" ADD CONSTRAINT "agent_errors_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_errors" ADD CONSTRAINT "agent_errors_confirmed_by_users_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_events" ADD CONSTRAINT "agent_events_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_events" ADD CONSTRAINT "agent_events_target_id_agents_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_reviews" ADD CONSTRAINT "daily_reviews_retired_id_agents_id_fk" FOREIGN KEY ("retired_id") REFERENCES "public"."agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_reviews" ADD CONSTRAINT "daily_reviews_successor_id_agents_id_fk" FOREIGN KEY ("successor_id") REFERENCES "public"."agents"("id") ON DELETE set null ON UPDATE no action;