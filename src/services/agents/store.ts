import { asc, desc, eq, isNull, ne, sql } from "drizzle-orm";
import {
  adoptedRepos,
  adoptionRuns,
  agentEvents,
  agentMemories,
  agentMessages,
  agentProviderState,
  agents,
} from "@/db/schema";
import type { AgentNode, MemoryItem, ProviderId, ProviderState } from "@/domain/agents/types";
import type { Db } from "@/services/types";
import { canSpawn } from "@/domain/agents/gamification";
import { DEFAULT_LIMITS } from "@/domain/agents/types";
import { addProgress, createWorldRecorder, inheritLessons, lockWorld } from "./world-store";
import type { AdoptionRunRecord, AgentStore } from "./store-types";

export const SUPER_AGENT_NAME = "Super Agent";
export const SUPER_AGENT_ROLE =
  "Your single point of contact: plans work, delegates to specialist sub-agents, reports back.";

type AgentRow = typeof agents.$inferSelect;
type MemoryRow = typeof agentMemories.$inferSelect;
type AdoptionRunRow = typeof adoptionRuns.$inferSelect;

export const toAdoptionRunRecord = (r: AdoptionRunRow): AdoptionRunRecord => ({
  id: r.id,
  startedAt: r.startedAt,
  finishedAt: r.finishedAt,
  trigger: r.trigger,
  status: r.status,
  repoFullName: r.repoFullName,
  errorMessage: r.errorMessage,
  durationMs: r.durationMs,
  provider: r.provider,
  triggeredBy: r.triggeredBy,
});

export const toAgentNode = (r: AgentRow): AgentNode => ({
  id: r.id,
  parentId: r.parentId,
  name: r.name,
  role: r.role,
  preferredProvider: r.preferredProvider,
  level: r.level,
  xp: r.xp,
  depth: r.depth,
  status: r.status,
});

export const toMemoryItem = (r: MemoryRow): MemoryItem => ({
  id: r.id,
  agentId: r.agentId,
  kind: r.kind,
  content: r.content,
  importance: r.importance,
  source: r.source,
  compactedFrom: r.compactedFrom ?? null,
  createdAt: r.createdAt,
});

/** Drizzle implementation of the agent runtime's persistence boundary. */
export function createDbStore(db: Db, maxTotalAgents = DEFAULT_LIMITS.maxTotalAgents, assignmentId?: string): AgentStore {
  // The root is the only row with a null parent (agents_single_root_uq).
  const findRoot = async (): Promise<AgentNode | null> => {
    const [row] = await db.select().from(agents).where(isNull(agents.parentId));
    return row ? toAgentNode(row) : null;
  };

  return {
    world: createWorldRecorder(db, assignmentId),
    async incrementProgress(agentId, amount) {
      await db.transaction((tx) => addProgress(tx, agentId, amount));
    },
    async ensureSuperAgent() {
      const existing = await findRoot();
      if (existing) return existing;
      // Race-safe: the partial unique index agents_single_root_uq makes a concurrent
      // second insert a no-op, then everyone reads the one winner.
      await db
        .insert(agents)
        .values({
          parentId: null,
          name: SUPER_AGENT_NAME,
          role: SUPER_AGENT_ROLE,
          preferredProvider: "anthropic",
          depth: 0,
        })
        .onConflictDoNothing();
      const root = await findRoot();
      if (!root) throw new Error("Could not create the Super Agent.");
      return root;
    },

    async getAgent(id) {
      const [row] = await db.select().from(agents).where(eq(agents.id, id));
      return row ? toAgentNode(row) : null;
    },

    async listAgents() {
      const rows = await db
        .select()
        .from(agents)
        .where(ne(agents.status, "retired"))
        .orderBy(asc(agents.depth), asc(agents.createdAt), asc(agents.name));
      return rows.map(toAgentNode);
    },

    async createAgent(input) {
      return db.transaction(async (tx) => {
        await lockWorld(tx);
        // Other turns may have filled the final slot since the model started.
        const roster = (await tx.select().from(agents).where(eq(agents.status, "active"))).map(toAgentNode);
        const parent = roster.find((a) => a.id === input.parentId);
        if (!parent || parent.depth + 1 !== input.depth) throw new Error("Invalid parent for this agent.");
        const decision = canSpawn(parent, roster, { ...DEFAULT_LIMITS, maxTotalAgents });
        if (!decision.ok) throw new Error(decision.reason);
        const [row] = await tx.insert(agents).values(input).returning();
        await inheritLessons(tx, row.id);
        await tx.insert(agentEvents).values({ agentId: row.id, assignmentId, kind: "spawned" });
        return toAgentNode(row);
      });
    },

    async setProgress(agentId, progress) {
      await db
        .update(agents)
        .set({ xp: progress.xp, level: progress.level })
        .where(eq(agents.id, agentId));
    },

    async listMemories(agentId, limit = 50) {
      const rows = await db
        .select()
        .from(agentMemories)
        .where(eq(agentMemories.agentId, agentId))
        .orderBy(desc(agentMemories.createdAt), desc(agentMemories.id))
        .limit(Math.max(1, Math.floor(limit)));
      return rows.map(toMemoryItem);
    },

    async addMemory(agentId, memory) {
      await db.insert(agentMemories).values({
        agentId,
        kind: memory.kind,
        content: memory.content,
        importance: memory.importance,
        source: memory.source,
        compactedFrom: memory.compactedFrom ?? null,
      });
    },

    async logMessage(msg) {
      await db.insert(agentMessages).values({
        assignmentId,
        taskId: msg.taskId,
        fromAgentId: msg.fromAgentId,
        toAgentId: msg.toAgentId,
        content: msg.content,
        provider: msg.provider,
        inputTokens: msg.inputTokens,
        outputTokens: msg.outputTokens,
      });
    },

    async getProviderStates() {
      const rows = await db.select().from(agentProviderState);
      const out: Partial<Record<ProviderId, ProviderState>> = {};
      for (const r of rows) out[r.provider] = { exhaustedUntil: r.exhaustedUntil, reason: r.reason };
      return out;
    },

    async markProviderExhausted(provider, until, reason) {
      const now = new Date();
      await db
        .insert(agentProviderState)
        .values({ provider, exhaustedUntil: until, reason, updatedAt: now })
        .onConflictDoUpdate({
          target: agentProviderState.provider,
          set: { exhaustedUntil: until, reason, updatedAt: now },
        });
    },

    async clearProviderState(provider) {
      await db.delete(agentProviderState).where(eq(agentProviderState.provider, provider));
    },

    async hasAdoptedRepo(fullName) {
      const [row] = await db
        .select({ id: adoptedRepos.id })
        .from(adoptedRepos)
        .where(sql`lower(${adoptedRepos.fullName}) = lower(${fullName})`);
      return Boolean(row);
    },

    async recordAdoptedRepo(input) {
      await db
        .insert(adoptedRepos)
        .values({
          fullName: input.fullName,
          url: input.url,
          stars: input.stars,
          summary: input.summary,
          adoptedByAgentId: input.adoptedByAgentId,
        })
        .onConflictDoNothing({ target: adoptedRepos.fullName });
    },

    async recordAdoptionRun(input) {
      const values = {
        ...(input.id ? { id: input.id } : {}),
        startedAt: input.startedAt,
        finishedAt: input.finishedAt,
        trigger: input.trigger,
        status: input.status,
        repoFullName: input.repoFullName,
        errorMessage: input.errorMessage,
        durationMs: input.durationMs,
        provider: input.provider,
        triggeredBy: input.triggeredBy,
      };
      const [row] = input.id
        ? await db
            .insert(adoptionRuns)
            .values(values)
            .onConflictDoUpdate({
              target: adoptionRuns.id,
              set: {
                finishedAt: input.finishedAt,
                status: input.status,
                repoFullName: input.repoFullName,
                errorMessage: input.errorMessage,
                durationMs: input.durationMs,
                provider: input.provider,
              },
            })
            .returning()
        : await db.insert(adoptionRuns).values(values).returning();
      return toAdoptionRunRecord(row);
    },

    async listAdoptionRuns(limit = 10) {
      const safeLimit = Math.min(Math.max(Math.floor(limit) || 10, 1), 100);
      const rows = await db
        .select()
        .from(adoptionRuns)
        .orderBy(desc(adoptionRuns.startedAt), desc(adoptionRuns.id))
        .limit(safeLimit);
      return rows.map(toAdoptionRunRecord);
    },
  };
}
