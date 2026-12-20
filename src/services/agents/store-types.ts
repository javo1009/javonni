import type {
  AgentNode,
  LlmRequest,
  LlmResponse,
  MemoryItem,
  MemoryKind,
  ProviderId,
  ProviderState,
} from "@/domain/agents/types";
import type { WorldRecorder } from "./world-store";

// Persistence boundary for the agent runtime. The runtime and router only talk to
// these interfaces, so they are unit-testable with an in-memory store and the real
// implementation (store.ts, drizzle) is swapped in by the service layer.

export interface AgentStore {
  world?: WorldRecorder;
  /** The single root agent. Creates it (level 1, preferred provider anthropic) if missing. */
  ensureSuperAgent(): Promise<AgentNode>;
  getAgent(id: string): Promise<AgentNode | null>;
  /** All non-retired agents. */
  listAgents(): Promise<AgentNode[]>;
  createAgent(input: {
    parentId: string;
    name: string;
    role: string;
    preferredProvider: ProviderId;
    depth: number;
  }): Promise<AgentNode>;
  /** Persist new xp/level (computed by domain/gamification). */
  setProgress(agentId: string, progress: { xp: number; level: number }): Promise<void>;
  /** Atomic XP awards for stores supporting overlapping turns and academy results. */
  incrementProgress?(agentId: string, amount: number): Promise<void>;

  listMemories(agentId: string, limit?: number): Promise<MemoryItem[]>;
  addMemory(
    agentId: string,
    memory: {
      kind: MemoryKind;
      content: string;
      importance: number;
      source: string;
      compactedFrom?: number | null;
    },
  ): Promise<void>;

  logMessage(msg: {
    taskId?: string;
    fromAgentId: string | null; // null = the human user
    toAgentId: string | null; // null = the human user
    content: string;
    provider: ProviderId | null;
    inputTokens: number;
    outputTokens: number;
  }): Promise<void>;

  getProviderStates(): Promise<Partial<Record<ProviderId, ProviderState>>>;
  markProviderExhausted(provider: ProviderId, until: Date, reason: string): Promise<void>;
  clearProviderState(provider: ProviderId): Promise<void>;

  hasAdoptedRepo(fullName: string): Promise<boolean>;
  recordAdoptedRepo(input: {
    fullName: string;
    url: string;
    stars: number;
    summary: string;
    adoptedByAgentId: string;
  }): Promise<void>;

  recordAdoptionRun(input: Omit<AdoptionRunRecord, "id"> & { id?: string }): Promise<AdoptionRunRecord>;
  listAdoptionRuns(limit?: number): Promise<AdoptionRunRecord[]>;
}

export type AdoptionTrigger = "cron" | "manual";
export type AdoptionRunStatus =
  | "running"
  | "adopted"
  | "none-found"
  | "already-adopted"
  | "failed"
  | "dry-run";

export type AdoptionRunRecord = {
  id: string;
  startedAt: Date;
  finishedAt: Date | null;
  trigger: AdoptionTrigger;
  status: AdoptionRunStatus;
  repoFullName: string | null;
  errorMessage: string | null;
  durationMs: number;
  provider: ProviderId | null;
  triggeredBy: string | null;
};

export type RoutedResponse = LlmResponse & {
  /** Providers that were tried and skipped/failed before this one answered, in order. */
  failedOver: ProviderId[];
};

/** Provider selection + failover. Implemented by router.ts. */
export interface LlmRouter {
  /**
   * Try `preferred` first, then the rest of the configured chain.
   * Throws AllProvidersFailedError if nothing answered.
   */
  complete(preferred: ProviderId, req: LlmRequest): Promise<RoutedResponse>;
}

export class AllProvidersFailedError extends Error {
  readonly attempts: { provider: ProviderId; outcome: string }[];
  constructor(attempts: { provider: ProviderId; outcome: string }[]) {
    super(
      attempts.length
        ? `No AI provider could answer (${attempts.map((a) => `${a.provider}: ${a.outcome}`).join("; ")}).`
        : "No AI provider is configured. Add at least one API key.",
    );
    this.name = "AllProvidersFailedError";
    this.attempts = attempts;
  }
}
