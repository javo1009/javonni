-- Remove DeepSeek (no login-based API exists). Move data off the value first, then recreate the enum.
-- agents.preferred_provider is NOT NULL, so agents that preferred deepseek fall back to openai.
UPDATE "agents" SET "preferred_provider" = 'openai' WHERE "preferred_provider" = 'deepseek';--> statement-breakpoint
-- A message's provider is informational; the deepseek attribution is dropped, the message is kept.
UPDATE "agent_messages" SET "provider" = NULL WHERE "provider" = 'deepseek';--> statement-breakpoint
DELETE FROM "agent_provider_state" WHERE "provider" = 'deepseek';--> statement-breakpoint
ALTER TABLE "agent_messages" ALTER COLUMN "provider" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "agent_provider_state" ALTER COLUMN "provider" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "agents" ALTER COLUMN "preferred_provider" SET DATA TYPE text;--> statement-breakpoint
DROP TYPE "public"."agent_provider";--> statement-breakpoint
CREATE TYPE "public"."agent_provider" AS ENUM('anthropic', 'openai');--> statement-breakpoint
ALTER TABLE "agent_messages" ALTER COLUMN "provider" SET DATA TYPE "public"."agent_provider" USING "provider"::"public"."agent_provider";--> statement-breakpoint
ALTER TABLE "agent_provider_state" ALTER COLUMN "provider" SET DATA TYPE "public"."agent_provider" USING "provider"::"public"."agent_provider";--> statement-breakpoint
ALTER TABLE "agents" ALTER COLUMN "preferred_provider" SET DATA TYPE "public"."agent_provider" USING "preferred_provider"::"public"."agent_provider";
