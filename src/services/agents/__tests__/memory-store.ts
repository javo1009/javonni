import type {
  AgentNode,
  MemoryItem,
  MemoryKind,
  ProviderId,
  ProviderState,
} from "@/domain/agents/types";
import type { AdoptionRunRecord, AgentStore } from "../store-types";

// In-memory AgentStore for unit tests (no database). Mirrors the rules of the real
// store: a single root, unique sibling names (case-insensitive), listAgents hides retired
// agents, memories are listed newest first.

export type StoredMessage = {
  id: string;
  fromAgentId: string | null;
  toAgentId: string | null;
  content: string;
  provider: ProviderId | null;
  inputTokens: number;
  outputTokens: number;
  createdAt: Date;
};

export type StoredAdoptedRepo = {
  fullName: string;
  url: string;
  stars: number;
  summary: string;
  adoptedByAgentId: string;
  adoptedAt: Date;
};

export type MemoryStore = AgentStore & {
  /** All agents including retired ones. */
  readonly agents: AgentNode[];
  /** All memories, oldest first. */
  readonly memories: (MemoryItem & { agentId: string })[];
  readonly messages: StoredMessage[];
  readonly providerStates: Partial<Record<ProviderId, ProviderState>>;
  readonly adoptedRepos: StoredAdoptedRepo[];
  readonly adoptionRuns: AdoptionRunRecord[];
  /** Seed an agent directly (tests). */
  seedAgent(input: Partial<AgentNode> & { name: string }): AgentNode;
  byName(name: string): AgentNode | undefined;
  memoriesOf(agentId: string): MemoryItem[];
};

export function createMemoryStore(opts: { now?: () => Date } = {}): MemoryStore {
  const now = opts.now ?? (() => new Date());
  const agents: AgentNode[] = [];
  const memories: MemoryItem[] = [];
  const messages: StoredMessage[] = [];
  const providerStates: Partial<Record<ProviderId, ProviderState>> = {};
  const adoptedRepos: StoredAdoptedRepo[] = [];
  const adoptionRuns: AdoptionRunRecord[] = [];
  let seq = 0;
  const nextId = (prefix: string) => `${prefix}-${++seq}`;

  const clone = (a: AgentNode): AgentNode => ({ ...a });

  function insertAgent(input: {
    parentId: string | null;
    name: string;
    role: string;
    preferredProvider: ProviderId;
    depth: number;
    level?: number;
    xp?: number;
    status?: AgentNode["status"];
  }): AgentNode {
    const lower = input.name.trim().toLowerCase();
    if (input.parentId === null) {
      if (agents.some((a) => a.parentId === null)) throw new Error("only one root agent is allowed");
    } else if (
      agents.some(
        (a) => a.parentId === input.parentId && a.name.trim().toLowerCase() === lower && a.status === "active",
      )
    ) {
      throw new Error(`duplicate sibling name: ${input.name}`);
    }
    const agent: AgentNode = {
      id: nextId("agent"),
      parentId: input.parentId,
      name: input.name,
      role: input.role,
      preferredProvider: input.preferredProvider,
      level: input.level ?? 1,
      xp: input.xp ?? 0,
      depth: input.depth,
      status: input.status ?? "active",
    };
    agents.push(agent);
    return agent;
  }

  return {
    get agents() {
      return agents;
    },
    get memories() {
      return memories;
    },
    get messages() {
      return messages;
    },
    get providerStates() {
      return providerStates;
    },
    get adoptedRepos() {
      return adoptedRepos;
    },
    get adoptionRuns() {
      return adoptionRuns;
    },

    seedAgent(input) {
      return insertAgent({
        parentId: input.parentId ?? null,
        name: input.name,
        role: input.role ?? "test agent",
        preferredProvider: input.preferredProvider ?? "anthropic",
        depth: input.depth ?? (input.parentId ? 1 : 0),
        level: input.level,
        xp: input.xp,
        status: input.status,
      });
    },
    byName(name) {
      return agents.find((a) => a.name.toLowerCase() === name.toLowerCase());
    },
    memoriesOf(agentId) {
      return memories.filter((m) => m.agentId === agentId);
    },

    async ensureSuperAgent() {
      const root = agents.find((a) => a.parentId === null);
      if (root) return clone(root);
      return clone(
        insertAgent({
          parentId: null,
          name: "Super Agent",
          role: "Your single point of contact: plans work, delegates to specialist sub-agents, reports back.",
          preferredProvider: "anthropic",
          depth: 0,
        }),
      );
    },
    async getAgent(id) {
      const a = agents.find((x) => x.id === id);
      return a ? clone(a) : null;
    },
    async listAgents() {
      return agents.filter((a) => a.status === "active").map(clone);
    },
    async createAgent(input) {
      return clone(insertAgent(input));
    },
    async setProgress(agentId, progress) {
      const a = agents.find((x) => x.id === agentId);
      if (!a) throw new Error(`unknown agent ${agentId}`);
      a.xp = progress.xp;
      a.level = progress.level;
    },

    async listMemories(agentId, limit = 50) {
      return memories
        .filter((m) => m.agentId === agentId)
        .slice()
        .reverse()
        .slice(0, limit)
        .map((m) => ({ ...m }));
    },
    async addMemory(
      agentId,
      memory: {
        kind: MemoryKind;
        content: string;
        importance: number;
        source: string;
        compactedFrom?: number | null;
      },
    ) {
      memories.push({
        id: nextId("mem"),
        agentId,
        createdAt: now(),
        ...memory,
        compactedFrom: memory.compactedFrom ?? null,
      });
    },

    async logMessage(msg) {
      messages.push({ id: nextId("msg"), createdAt: now(), ...msg });
    },

    async getProviderStates() {
      const out: Partial<Record<ProviderId, ProviderState>> = {};
      for (const [k, v] of Object.entries(providerStates)) {
        out[k as ProviderId] = { ...v };
      }
      return out;
    },
    async markProviderExhausted(provider, until, reason) {
      providerStates[provider] = { exhaustedUntil: until, reason };
    },
    async clearProviderState(provider) {
      delete providerStates[provider];
    },

    async hasAdoptedRepo(fullName) {
      const key = fullName.toLowerCase();
      return adoptedRepos.some((r) => r.fullName.toLowerCase() === key);
    },
    async recordAdoptedRepo(input) {
      if (adoptedRepos.some((r) => r.fullName.toLowerCase() === input.fullName.toLowerCase())) return;
      adoptedRepos.push({ ...input, adoptedAt: now() });
    },

    async recordAdoptionRun(input) {
      if (input.id) {
        const existing = adoptionRuns.find((r) => r.id === input.id);
        if (existing) {
          Object.assign(existing, {
            finishedAt: input.finishedAt,
            status: input.status,
            repoFullName: input.repoFullName,
            errorMessage: input.errorMessage,
            durationMs: input.durationMs,
            provider: input.provider,
          });
          return { ...existing };
        }
      }
      const record: AdoptionRunRecord = {
        id: input.id ?? nextId("run"),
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
      adoptionRuns.push(record);
      return { ...record };
    },

    async listAdoptionRuns(limit = 10) {
      const safeLimit = Math.min(Math.max(Math.floor(limit) || 10, 1), 100);
      return [...adoptionRuns]
        .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())
        .slice(0, safeLimit)
        .map((r) => ({ ...r }));
    },
  };
}
