import { PROVIDERS, type ErrorClass, type ProviderId, type ProviderState } from "./types";

// Provider failover policy: ordering, error classification, cooldowns. Pure.

export const DEFAULT_ORDER: ProviderId[] = ["anthropic", "openai", "deepseek"];

/** Parse a comma list such as "openai, Anthropic". Invalid/duplicate entries are dropped; missing providers are appended. */
export function parseProviderOrder(raw: string | undefined): ProviderId[] {
  const out: ProviderId[] = [];
  for (const part of (raw ?? "").split(",")) {
    const id = part.trim().toLowerCase();
    if ((PROVIDERS as readonly string[]).includes(id) && !out.includes(id as ProviderId)) {
      out.push(id as ProviderId);
    }
  }
  for (const id of DEFAULT_ORDER) if (!out.includes(id)) out.push(id);
  return out;
}

/** Preferred provider first, then the remaining providers in `order` (no duplicates). */
export function resolveChain(preferred: ProviderId, order: ProviderId[]): ProviderId[] {
  const chain: ProviderId[] = [preferred];
  for (const id of order) if (!chain.includes(id)) chain.push(id);
  return chain;
}

const QUOTA_MARKERS = [
  "insufficient_quota",
  "credit_balance",
  "credit balance",
  "spend limit",
  "spend_limit",
  "project_spend_limit_exceeded",
  "organization_usage_limit_exceeded",
  "usage limit",
  "billing",
];

/**
 * Decide what to do after a failed provider call. `status` 0 means a network error or timeout.
 * The body is matched as lower-cased text; no JSON parsing is required.
 */
export function classifyError(provider: ProviderId, status: number, body: string): ErrorClass {
  const text = (body ?? "").toLowerCase();
  if (!Number.isFinite(status) || status <= 0) return "retry";
  if (status >= 500) return "retry";
  if (status === 401 || status === 403) return "fatal";
  if (status === 402) return "exhausted";
  if (status === 429) {
    return QUOTA_MARKERS.some((m) => text.includes(m)) ? "exhausted" : "retry";
  }
  if (status === 400) {
    if (provider === "anthropic" && text.includes("credit balance is too low")) return "exhausted";
    return "fatal";
  }
  if (status === 404 || status === 422) return "fatal";
  return "retry";
}

export const DEFAULT_COOLDOWN_MS = 60 * 60 * 1000;

/** When an exhausted provider may be tried again: at least 60 minutes, longer if the provider asked for it. */
export function cooldownUntil(now: Date, retryAfterMs: number | null): Date {
  const asked = retryAfterMs !== null && Number.isFinite(retryAfterMs) ? retryAfterMs : 0;
  return new Date(now.getTime() + Math.max(asked, DEFAULT_COOLDOWN_MS));
}

/** No stored state, or its cooldown has ended, means the provider may be used. */
export function isAvailable(state: ProviderState | undefined, now: Date): boolean {
  if (!state) return true;
  return state.exhaustedUntil.getTime() <= now.getTime();
}
