import { ArrowLeft, MessageSquare } from "lucide-react";
import type { Metadata } from "next";
import { World } from "@/components/agents/world";
import { AgentConversation } from "@/components/agents/world-conversation";
import { ButtonLink, PageHeader, buttonClass } from "@/components/ui";
import { adminContext } from "@/server/context";
import { createRuntimeDeps, getOverview } from "@/services/agents";
import { getWorld } from "@/services/agents/world";

export const metadata: Metadata = { title: "Agent World" };
export const maxDuration = 60;

export default async function WorldPage() {
  const { actor, db, user } = await adminContext();
  const overview = await getOverview(db, actor, createRuntimeDeps(db));
  const initial = await getWorld(db, actor);

  return (
    <>
      <PageHeader
        eyebrow="Admin · Agents"
        title="Agent World"
        actions={
          <>
            <ButtonLink href="/admin/agents" variant="secondary">
              <ArrowLeft aria-hidden size={16} /> Agents
            </ButtonLink>
            <a href="#agent-message" className={buttonClass()}>
              <MessageSquare aria-hidden size={16} /> Talk to Super Agent
            </a>
          </>
        }
      />
      <World initial={initial} demo={process.env.AGENTS_FAKE_PROVIDER === "1"}>
        <AgentConversation messages={overview.recentMessages} timeZone={user.timezone} />
      </World>
    </>
  );
}
