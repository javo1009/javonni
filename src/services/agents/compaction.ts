import { and, asc, eq, inArray, lte } from "drizzle-orm";
import { agentMemories, auditLog, users } from "@/db/schema";
import {
  COMPACTION_SYSTEM_PROMPT,
  buildCompactionPrompt,
  parseCompactionReply,
  planAgentCompaction,
  resolveCompactionPolicy,
  type CompactionPolicy,
} from "@/domain/agents/memory";
import { DEFAULT_LIMITS } from "@/domain/agents/types";
import { assertAdmin } from "@/services/admin";
import type { Actor, Db } from "@/services/types";
import type { AgentCompactionOutcome, CompactionReport } from "./api-types";
import type { RuntimeDeps } from "./runtime";
import { toMemoryItem } from "./store";

// No "server-only" import so CLI scripts and Vitest tests can call compactMemories directly.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class CandidateSetChangedError extends Error {
  constructor() {
    super("Compaction aborted: candidate set changed concurrently.");
  }
}

export type CompactMemoriesOptions = {
  deps: RuntimeDeps;
  dryRun?: boolean;
  policy?: Partial<CompactionPolicy>;
};

/**
 * Compact old, low-importance episode memories for every active agent above the threshold.
 * High-importance memories (>= 4 by default), facts, lessons, and newest episodes are never removed.
 * If the LLM fails or returns invalid output, that agent's memories are left untouched.
 */
export async function compactMemories(
  db: Db,
  actor: Actor,
  opts: CompactMemoriesOptions,
): Promise<CompactionReport> {
  assertAdmin(actor);
  const { deps } = opts;
  const resolvedPolicy = resolveCompactionPolicy(opts.policy);
  const dryRun = Boolean(opts.dryRun);
  const agents = await deps.store.listAgents();

  const outcomes: AgentCompactionOutcome[] = [];
  let totalCompactedFrom = 0;
  let totalCreated = 0;

  for (const agent of agents) {
    const rows = await db
      .select()
      .from(agentMemories)
      .where(eq(agentMemories.agentId, agent.id))
      .orderBy(asc(agentMemories.createdAt), asc(agentMemories.id));
    const memories = rows.map(toMemoryItem);
    const plan = planAgentCompaction(memories, resolvedPolicy);

    if (!plan.shouldCompact) {
      outcomes.push({
        agentId: agent.id,
        agentName: agent.name,
        status: "skipped",
        totalMemories: memories.length,
        compactedFrom: 0,
        createdCount: 0,
        provider: null,
        reason: plan.reason,
      });
      continue;
    }

    if (dryRun) {
      outcomes.push({
        agentId: agent.id,
        agentName: agent.name,
        status: "dry-run",
        totalMemories: memories.length,
        compactedFrom: plan.candidates.length,
        createdCount: 0,
        provider: null,
      });
      totalCompactedFrom += plan.candidates.length;
      continue;
    }

    let res: Awaited<ReturnType<RuntimeDeps["router"]["complete"]>>;
    try {
      res = await deps.router.complete(agent.preferredProvider, {
        tier: "fast",
        system: COMPACTION_SYSTEM_PROMPT,
        messages: [{ role: "user", content: buildCompactionPrompt(agent, plan.candidates) }],
        maxTokens: DEFAULT_LIMITS.maxOutputTokens,
      });
    } catch (err) {
      outcomes.push({
        agentId: agent.id,
        agentName: agent.name,
        status: "failed",
        totalMemories: memories.length,
        compactedFrom: 0,
        createdCount: 0,
        provider: null,
        reason: err instanceof Error ? err.message : String(err),
      });
      continue;
    }

    const summaries = parseCompactionReply(res.text, plan.candidates.length);
    if (!summaries) {
      outcomes.push({
        agentId: agent.id,
        agentName: agent.name,
        status: "failed",
        totalMemories: memories.length,
        compactedFrom: 0,
        createdCount: 0,
        provider: res.provider,
        reason: "invalid-llm-output",
      });
      continue;
    }

    const candidateIds = plan.candidates.map((c) => c.id);
    let compactedCount: number;
    try {
      compactedCount = await db.transaction(async (tx) => {
        const deleted = await tx
          .delete(agentMemories)
          .where(
            and(
              eq(agentMemories.agentId, agent.id),
              inArray(agentMemories.id, candidateIds),
              lte(agentMemories.importance, resolvedPolicy.maxImportance),
            ),
          )
          .returning({ id: agentMemories.id });

        if (deleted.length !== candidateIds.length) {
          throw new CandidateSetChangedError();
        }

        await tx.insert(agentMemories).values(
          summaries.map((s) => ({
            agentId: agent.id,
            kind: s.kind,
            content: s.content,
            importance: s.importance,
            source: "compaction",
            compactedFrom: deleted.length,
          })),
        );

        const [userRow] = UUID_RE.test(actor.id)
          ? await tx.select({ id: users.id }).from(users).where(eq(users.id, actor.id))
          : [];
        await tx.insert(auditLog).values({
          actorId: userRow?.id ?? null,
          action: "agents.compact",
          entity: "agent",
          entityId: agent.id,
          meta: {
            compactedFrom: deleted.length,
            summaryCount: summaries.length,
            provider: res.provider,
          },
        });
        return deleted.length;
      });
    } catch (err) {
      if (!(err instanceof CandidateSetChangedError)) throw err;
      outcomes.push({
        agentId: agent.id,
        agentName: agent.name,
        status: "failed",
        totalMemories: memories.length,
        compactedFrom: 0,
        createdCount: 0,
        provider: res.provider,
        reason: "candidate-set-changed",
      });
      continue;
    }

    outcomes.push({
      agentId: agent.id,
      agentName: agent.name,
      status: "compacted",
      totalMemories: memories.length,
      compactedFrom: compactedCount,
      createdCount: summaries.length,
      provider: res.provider,
    });
    totalCompactedFrom += compactedCount;
    totalCreated += summaries.length;
  }

  return { dryRun, agents: outcomes, totalCompactedFrom, totalCreated };
}
