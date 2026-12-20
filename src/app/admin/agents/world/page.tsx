import { MessageSquare } from "lucide-react";
import type { Metadata } from "next";
import { World } from "@/components/agents/world";
import { AgentConversation } from "@/components/agents/world-conversation";
import { PageHeader, buttonClass } from "@/components/ui";
import { adminContext } from "@/server/context";
import { createRuntimeDeps, getOverview } from "@/services/agents";
import { getWorld } from "@/services/agents/world";

export const metadata: Metadata = { title: { absolute: "Agent World" } };
export const maxDuration = 60;

export default async function WorldPage({ searchParams }: {
  searchParams: Promise<{ agent?: string }>;
}) {
  const { actor, db, user } = await adminContext();
  const overview = await getOverview(db, actor, createRuntimeDeps(db));
  const initial = await getWorld(db, actor, (await searchParams).agent);

  return (
    <>
      <PageHeader
        eyebrow="Admin · Agents"
        title="Agent World"
        actions={
          <a href="#agent-message" className={buttonClass()}>
            <MessageSquare aria-hidden size={16} /> Talk to Super Agent
          </a>
        }
      />
      <World key={initial.detail.agentId} initial={initial} demo={process.env.AGENTS_FAKE_PROVIDER === "1"}>
        <AgentConversation messages={overview.recentMessages} timeZone={user.timezone} />
      </World>
    </>
  );
}
