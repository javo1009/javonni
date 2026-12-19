import type { ChatStreamEvent } from "@/domain/agents/stream";
import type { AgentNode, MemoryItem, ProviderId } from "@/domain/agents/types";

// Shapes returned by the public service API (services/agents/index.ts).
// Client-safe: plain JSON (dates are ISO strings), no secrets.

export type AgentView = AgentNode & {
  /** XP earned inside the current level, and XP needed to finish it. */
  xpIntoLevel: number;
  xpForNextLevel: number;
  /** Max direct children at this level, and how many it has now. */
  slots: number;
  children: number;
  memoryCount: number;
};

export type ProviderView = {
  id: ProviderId;
  /** "cli" = the vendor's own CLI logged in on this machine, "api" = API key, "fake" = tests. Null when unavailable. */
  transport: "api" | "cli" | "fake" | null;
  configured: boolean;
  /** CLI transport: a call failed because nobody is logged in. */
  needsLogin: boolean;
  /** What the user should do, e.g. "Run `claude login` on the server". Null when nothing to do. */
  loginHint: string | null;
  /** ISO time until which the provider is skipped, or null when available. */
  exhaustedUntil: string | null;
  reason: string | null;
};

export type MessageView = {
  id: string;
  fromName: string | null; // null = you
  toName: string | null; // null = you
  content: string;
  provider: ProviderId | null;
  createdAt: string;
};

export type AdoptedRepoView = {
  fullName: string;
  url: string;
  stars: number;
  summary: string;
  adoptedAt: string;
};

export type AdoptionRunView = {
  id: string;
  startedAt: string;
  finishedAt: string | null;
  trigger: "cron" | "manual";
  status: "running" | "adopted" | "none-found" | "already-adopted" | "failed" | "dry-run";
  repoFullName: string | null;
  errorMessage: string | null;
  durationMs: number;
  provider: ProviderId | null;
};

export type AgentsOverview = {
  agents: AgentView[];
  providers: ProviderView[];
  recentMessages: MessageView[];
  adopted: AdoptedRepoView[];
  adoptionRuns: AdoptionRunView[];
};

export type TraceStep = {
  agentName: string;
  /** What happened: "answered", "delegated to X", "spawned X", "refused spawn: <why>" … */
  note: string;
  provider: ProviderId | null;
};

export type ChatResult = {
  reply: string;
  trace: TraceStep[];
  levelUps: { agentName: string; level: number }[];
  failovers: { from: ProviderId; to: ProviderId }[];
  /** True when a limit (calls, depth, deadline) cut the turn short. */
  partial: boolean;
};

export type AgentMemoryView = Pick<MemoryItem, "kind" | "content" | "importance" | "source"> & {
  compactedFrom: number | null;
  createdAt: string;
};

export type AgentChatStreamEvent = ChatStreamEvent<ChatResult>;

export type AgentCompactionOutcome = {
  agentId: string;
  agentName: string;
  status: "skipped" | "dry-run" | "compacted" | "failed";
  totalMemories: number;
  compactedFrom: number;
  createdCount: number;
  provider: ProviderId | null;
  reason?: string;
};

export type CompactionReport = {
  dryRun: boolean;
  agents: AgentCompactionOutcome[];
  totalCompactedFrom: number;
  totalCreated: number;
};
