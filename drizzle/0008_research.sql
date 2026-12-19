CREATE TABLE "assignment_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"assignment_id" uuid NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	"outcome" text DEFAULT 'running' NOT NULL,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "research_assignments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_by" uuid NOT NULL,
	"title" text NOT NULL,
	"instructions" text NOT NULL,
	"criteria" text DEFAULT '' NOT NULL,
	"priority" integer DEFAULT 2 NOT NULL,
	"status" text DEFAULT 'backlog' NOT NULL,
	"reference_text" text DEFAULT '' NOT NULL,
	"repository" text DEFAULT '' NOT NULL,
	"feedback" text DEFAULT '' NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "research_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"assignment_id" uuid NOT NULL,
	"attempt_id" uuid NOT NULL,
	"body" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reviewed_at" timestamp with time zone,
	"reviewed_by" uuid,
	"decision" text,
	"feedback" text DEFAULT '' NOT NULL,
	CONSTRAINT "research_reports_attempt_id_unique" UNIQUE("attempt_id")
);
--> statement-breakpoint
CREATE TABLE "research_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"assignment_id" uuid NOT NULL,
	"source_id" text NOT NULL,
	"title" text NOT NULL,
	"url" text,
	"content" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "research_usage" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"assignment_id" uuid NOT NULL,
	"attempt_id" uuid NOT NULL,
	"stage" text NOT NULL,
	"provider" text NOT NULL,
	"model" text DEFAULT '' NOT NULL,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"estimated" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'reserved' NOT NULL,
	"response" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "research_worker" (
	"id" text PRIMARY KEY NOT NULL,
	"status" text NOT NULL,
	"mode" text NOT NULL,
	"detail" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_events" ADD COLUMN "assignment_id" uuid;--> statement-breakpoint
ALTER TABLE "agent_messages" ADD COLUMN "assignment_id" uuid;--> statement-breakpoint
ALTER TABLE "assignment_attempts" ADD CONSTRAINT "assignment_attempts_assignment_id_research_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."research_assignments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "research_assignments" ADD CONSTRAINT "research_assignments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "research_reports" ADD CONSTRAINT "research_reports_assignment_id_research_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."research_assignments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "research_reports" ADD CONSTRAINT "research_reports_attempt_id_assignment_attempts_id_fk" FOREIGN KEY ("attempt_id") REFERENCES "public"."assignment_attempts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "research_reports" ADD CONSTRAINT "research_reports_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "research_sources" ADD CONSTRAINT "research_sources_assignment_id_research_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."research_assignments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "research_usage" ADD CONSTRAINT "research_usage_assignment_id_research_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."research_assignments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "research_usage" ADD CONSTRAINT "research_usage_attempt_id_assignment_attempts_id_fk" FOREIGN KEY ("attempt_id") REFERENCES "public"."assignment_attempts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "one_running_research_attempt" ON "assignment_attempts" USING btree ("outcome") WHERE "assignment_attempts"."outcome" = 'running';--> statement-breakpoint
CREATE INDEX "research_attempt_idx" ON "assignment_attempts" USING btree ("assignment_id","started_at");--> statement-breakpoint
CREATE INDEX "research_queue_idx" ON "research_assignments" USING btree ("status","priority" DESC NULLS LAST,"created_at");--> statement-breakpoint
CREATE INDEX "research_report_idx" ON "research_reports" USING btree ("assignment_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "one_pending_report" ON "research_reports" USING btree ("assignment_id") WHERE "research_reports"."decision" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "research_source_uq" ON "research_sources" USING btree ("assignment_id","source_id");--> statement-breakpoint
CREATE INDEX "research_usage_time_idx" ON "research_usage" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "research_usage_assignment_idx" ON "research_usage" USING btree ("assignment_id");--> statement-breakpoint
ALTER TABLE "agent_events" ADD CONSTRAINT "agent_events_assignment_id_research_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."research_assignments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_messages" ADD CONSTRAINT "agent_messages_assignment_id_research_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."research_assignments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_events_assignment_idx" ON "agent_events" USING btree ("assignment_id");