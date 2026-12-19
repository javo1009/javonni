CREATE TYPE "public"."adoption_run_status" AS ENUM('running', 'adopted', 'none-found', 'already-adopted', 'failed', 'dry-run');--> statement-breakpoint
CREATE TYPE "public"."adoption_run_trigger" AS ENUM('cron', 'manual');--> statement-breakpoint
CREATE TABLE "adoption_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"trigger" "adoption_run_trigger" NOT NULL,
	"status" "adoption_run_status" NOT NULL,
	"repo_full_name" text,
	"error_message" text,
	"duration_ms" integer DEFAULT 0 NOT NULL,
	"provider" "agent_provider",
	"triggered_by" uuid
);
--> statement-breakpoint
ALTER TABLE "agent_memories" ADD COLUMN "compacted_from" integer;--> statement-breakpoint
ALTER TABLE "adoption_runs" ADD CONSTRAINT "adoption_runs_triggered_by_users_id_fk" FOREIGN KEY ("triggered_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "adoption_runs_started_idx" ON "adoption_runs" USING btree ("started_at");