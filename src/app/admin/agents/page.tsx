import type { Metadata } from "next";
import { AdoptedRepos } from "@/components/agents/adopted-repos";
import { AdoptionRuns } from "@/components/agents/adoption-runs";
import { AgentTree } from "@/components/agents/agent-tree";
import { Blocks } from "lucide-react";
import { AgentConversation } from "@/components/agents/world-conversation";
import { MemoryList } from "@/components/agents/memory-list";
import { ProviderStatus } from "@/components/agents/provider-status";
import { ButtonLink, PageHeader } from "@/components/ui";
import { adminContext } from "@/server/context";
import {
  createRuntimeDeps,
  getAgentMemories,
  getOverview,
} from "@/services/agents";

export const metadata: Metadata = { title: "Agents" };
// A turn can fan out to several sub-agents; this also applies to the server action used on this page.
export const maxDuration = 60;

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function AgentsPage({
  searchParams,
}: PageProps<"/admin/agents">) {
  const sp = await searchParams;
  const { actor, db, user } = await adminContext();
  const overview = await getOverview(db, actor, createRuntimeDeps(db));

  const root = overview.agents.find((a) => a.parentId === null);
  const selected = overview.agents.find((a) => a.id === one(sp.agent)) ?? root;
  const memories = selected
    ? await getAgentMemories(db, actor, selected.id)
    : [];

  return (
    <>
      <PageHeader
        eyebrow="Admin"
        title="Agents"
        actions={
          <ButtonLink href="/admin/agents/world">
            <Blocks aria-hidden size={18} /> Agent World
          </ButtonLink>
        }
        description="A Super Agent you talk to, and the specialist sub-agents it creates and manages. They level up as they work, remember what they learn, and switch AI provider on their own when one runs out of credit."
      />
      <div className="grid items-start gap-6 pb-12 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="min-w-0 space-y-6">
          <AgentConversation messages={overview.recentMessages} timeZone={user.timezone} />
          <MemoryList
            agentName={selected?.name ?? null}
            memories={memories}
            timeZone={user.timezone}
          />
        </div>
        <div className="min-w-0 space-y-6">
          <AgentTree agents={overview.agents} selectedId={selected?.id} />
          <ProviderStatus
            providers={overview.providers}
            timeZone={user.timezone}
          />
          <AdoptionRuns runs={overview.adoptionRuns} timeZone={user.timezone} />
          <AdoptedRepos repos={overview.adopted} timeZone={user.timezone} />
        </div>
      </div>
    </>
  );
}
