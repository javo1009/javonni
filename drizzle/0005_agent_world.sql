CREATE TABLE "academy_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"task_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"lesson_id" uuid NOT NULL,
	"passed" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "academy_attempts_task_id_unique" UNIQUE("task_id")
);
--> statement-breakpoint
CREATE TABLE "agent_errors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"task_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"lesson_id" uuid NOT NULL,
	"confirmed_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_errors_task_id_unique" UNIQUE("task_id")
);
--> statement-breakpoint
CREATE TABLE "agent_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"task_id" uuid,
	"agent_id" uuid NOT NULL,
	"target_id" uuid,
	"kind" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_turns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "daily_reviews" (
	"day" date PRIMARY KEY NOT NULL,
	"retired_id" uuid,
	"successor_id" uuid,
	"errors" integer DEFAULT 0 NOT NULL,
	"tasks" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "shared_lessons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"content" text NOT NULL,
	"question" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shared_lessons_content_unique" UNIQUE("content")
);
--> statement-breakpoint
DROP INDEX "agents_sibling_name_uq";--> statement-breakpoint
ALTER TABLE "agent_memories" ADD COLUMN "lesson_id" uuid;--> statement-breakpoint
ALTER TABLE "agent_messages" ADD COLUMN "task_id" uuid;--> statement-breakpoint
ALTER TABLE "academy_attempts" ADD CONSTRAINT "academy_attempts_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "academy_attempts" ADD CONSTRAINT "academy_attempts_lesson_id_shared_lessons_id_fk" FOREIGN KEY ("lesson_id") REFERENCES "public"."shared_lessons"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_errors" ADD CONSTRAINT "agent_errors_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_errors" ADD CONSTRAINT "agent_errors_lesson_id_shared_lessons_id_fk" FOREIGN KEY ("lesson_id") REFERENCES "public"."shared_lessons"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_errors" ADD CONSTRAINT "agent_errors_confirmed_by_users_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_events" ADD CONSTRAINT "agent_events_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_events" ADD CONSTRAINT "agent_events_target_id_agents_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."agents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_reviews" ADD CONSTRAINT "daily_reviews_retired_id_agents_id_fk" FOREIGN KEY ("retired_id") REFERENCES "public"."agents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_reviews" ADD CONSTRAINT "daily_reviews_successor_id_agents_id_fk" FOREIGN KEY ("successor_id") REFERENCES "public"."agents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "academy_pass_once" ON "academy_attempts" USING btree ("agent_id","lesson_id") WHERE "academy_attempts"."passed";--> statement-breakpoint
CREATE INDEX "academy_queue_idx" ON "academy_attempts" USING btree ("agent_id","lesson_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_events_kind_time_idx" ON "agent_events" USING btree ("kind","created_at");--> statement-breakpoint
CREATE INDEX "agent_events_agent_idx" ON "agent_events" USING btree ("agent_id","id");--> statement-breakpoint
CREATE INDEX "agent_events_task_idx" ON "agent_events" USING btree ("task_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_events_completed_uq" ON "agent_events" USING btree ("task_id") WHERE "agent_events"."kind" = 'completed';--> statement-breakpoint
ALTER TABLE "agent_memories" ADD CONSTRAINT "agent_memories_lesson_id_shared_lessons_id_fk" FOREIGN KEY ("lesson_id") REFERENCES "public"."shared_lessons"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_memories_lesson_uq" ON "agent_memories" USING btree ("agent_id","lesson_id");--> statement-breakpoint
CREATE UNIQUE INDEX "agents_active_sibling_name_uq" ON "agents" USING btree ("parent_id","name") WHERE "agents"."status" = 'active';--> statement-breakpoint
ALTER TABLE "agent_messages" ADD CONSTRAINT "agent_messages_task_id_unique" UNIQUE("task_id");