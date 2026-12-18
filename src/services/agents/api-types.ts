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
  configured: boolean;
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

export type AgentsOverview = {
  agents: AgentView[];
  providers: ProviderView[];
  recentMessages: MessageView[];
  adopted: AdoptedRepoView[];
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
  createdAt: string;
};
