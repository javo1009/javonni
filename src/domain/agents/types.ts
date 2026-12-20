// Shared contract for the agent ecosystem. Pure types only (plus one error class):
// no DB, no framework, no env. Every other agents module builds on this file.

export const PROVIDERS = ["anthropic", "openai"] as const;
export type ProviderId = (typeof PROVIDERS)[number];

/** `fast` = cheap/quick model, `strong` = best model of that provider. */
export type Tier = "fast" | "strong";

export type MemoryKind = "fact" | "episode" | "lesson";
export type AgentStatus = "active" | "retired";

export type AgentNode = {
  id: string;
  parentId: string | null;
  name: string;
  /** One-line job description; becomes part of the agent's system prompt. */
  role: string;
  preferredProvider: ProviderId;
  level: number;
  xp: number;
  /** 0 for the Super Agent, 1 for its children, … */
  depth: number;
  status: AgentStatus;
};

export type MemoryItem = {
  id: string;
  agentId: string;
  kind: MemoryKind;
  content: string;
  /** 1 (trivia) … 5 (critical). */
  importance: number;
  /** Where it came from: "chat", "weekly-trending", "compaction", … */
  source: string;
  /** Number of original memories merged into this memory, if compacted. */
  compactedFrom?: number | null;
  createdAt: Date;
};

export type ChatMessage = { role: "user" | "assistant"; content: string };

export type LlmRequest = {
  /** A stable workflow step for background usage accounting and recovery. */
  researchStage?: string;
  tier: Tier;
  system: string;
  messages: ChatMessage[];
  maxTokens: number;
};

export type LlmResponse = {
  text: string;
  inputTokens: number;
  outputTokens: number;
  /** True when token counts were estimated from text length. */
  estimated?: boolean;
  provider: ProviderId;
  model: string;
};

/** What the router does with a failed provider call. */
export type ErrorClass =
  /** Transient (rate limit, overload, 5xx, network): try the next provider now. */
  | "retry"
  /** Quota/credit/spend cap gone: skip this provider until a cooldown ends. */
  | "exhausted"
  /** Our request is wrong or key is bad: do not keep hammering this provider. */
  | "fatal";

/**
 * Thrown by provider adapters on any non-2xx answer or network failure.
 * `status` is 0 for network errors/timeouts. `body` is the (truncated) raw response text.
 * Adapters do NOT classify; `domain/agents/failover.ts` does.
 */
export class ProviderHttpError extends Error {
  readonly provider: ProviderId;
  readonly status: number;
  readonly body: string;
  readonly retryAfterMs: number | null;
  constructor(init: {
    provider: ProviderId;
    status: number;
    body: string;
    retryAfterMs?: number | null;
  }) {
    super(`${init.provider} request failed (${init.status})`);
    this.name = "ProviderHttpError";
    this.provider = init.provider;
    this.status = init.status;
    this.body = init.body;
    this.retryAfterMs = init.retryAfterMs ?? null;
  }
}

/** One provider adapter (Anthropic, OpenAI, or the fake one for tests). */
export type Transport = "api" | "cli" | "fake";

export interface LlmProvider {
  readonly id: ProviderId;
  /** How this provider reaches the model: HTTP API key, the vendor's logged-in CLI, or the test fake. */
  readonly transport: Transport;
  /** True when usable (API key set, or CLI binary found); unconfigured providers are skipped silently. */
  isConfigured(): boolean;
  /**
   * CLI transports only: true after a call failed because the user is not logged in.
   * Cleared again by the next successful call.
   */
  needsLogin?(): boolean;
  /**
   * CLI transports only: ask the CLI whether anybody is logged in (cheap, cached for a short time).
   * Returns true/false, or null when it cannot tell. Updates what needsLogin() reports.
   */
  checkLogin?(): Promise<boolean | null>;
  /** Human instruction shown in the UI when login is needed, e.g. "Run `claude login`". */
  readonly loginHint?: string;
  /** Throws ProviderHttpError on failure. */
  complete(req: LlmRequest): Promise<LlmResponse>;
}

export type ProviderState = {
  exhaustedUntil: Date;
  reason: string;
};

/** Hard per-turn limits so a turn can never loop or run up a bill. */
export type TurnLimits = {
  maxLlmCalls: number;
  maxDepth: number;
  maxTotalAgents: number;
  maxOutputTokens: number;
  /** Wall-clock budget for the whole turn, in ms. */
  deadlineMs: number;
};

export const DEFAULT_LIMITS: TurnLimits = {
  maxLlmCalls: 12,
  maxDepth: 3,
  maxTotalAgents: 25,
  maxOutputTokens: 1024,
  deadlineMs: 50_000,
};
