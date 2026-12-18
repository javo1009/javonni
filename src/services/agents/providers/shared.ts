import type * as z from "zod";
import { ProviderHttpError, type ProviderId, type Tier } from "@/domain/agents/types";

// Helpers shared by the three HTTP adapters. Nothing here ever logs or returns the
// API key: every string that may end up in an error goes through `redact`.

export const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_BODY_CHARS = 2000;

export type Env = Record<string, string | undefined>;

/** Retry-After is either delta-seconds or an HTTP date. */
export function parseRetryAfter(header: string | null | undefined, nowMs = Date.now()): number | null {
  const value = header?.trim();
  if (!value) return null;
  if (/^\d+(\.\d+)?$/.test(value)) return Math.round(parseFloat(value) * 1000);
  const at = Date.parse(value);
  if (Number.isNaN(at)) return null;
  return Math.max(0, at - nowMs);
}

export function redact(text: string, secrets: string[]): string {
  let out = text;
  for (const s of secrets) {
    if (s.length >= 4) out = out.split(s).join("[redacted]");
  }
  return out;
}

export function readKey(env: Env, name: string): string | null {
  const v = env[name]?.trim();
  return v ? v : null;
}

export function readTimeoutMs(env: Env): number {
  const n = Number(env.AGENTS_PROVIDER_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_TIMEOUT_MS;
}

export function pickModel(
  env: Env,
  prefix: string,
  defaults: { strong: string; fast: string },
  tier: Tier,
): string {
  const fromEnv = env[`${prefix}_MODEL_${tier === "strong" ? "STRONG" : "FAST"}`]?.trim();
  return fromEnv || defaults[tier];
}

/** POST JSON, map any failure to ProviderHttpError, return the zod-parsed body. */
export async function postJson<S extends z.ZodType>(args: {
  provider: ProviderId;
  url: string;
  headers: Record<string, string>;
  body: unknown;
  apiKey: string;
  fetchImpl: typeof fetch | undefined;
  timeoutMs: number;
  schema: S;
}): Promise<z.output<S>> {
  const { provider, apiKey } = args;
  const secrets = [apiKey];
  // Resolve lazily so tests can stub the global fetch after the adapter was created.
  const doFetch = args.fetchImpl ?? fetch;

  let res: Response;
  let text: string;
  try {
    res = await doFetch(args.url, {
      method: "POST",
      headers: { "content-type": "application/json", ...args.headers },
      body: JSON.stringify(args.body),
      signal: AbortSignal.timeout(args.timeoutMs),
    });
    text = await res.text();
  } catch (err) {
    const name = err instanceof Error ? err.name : "Error";
    const message = err instanceof Error ? err.message : String(err);
    throw new ProviderHttpError({
      provider,
      status: 0,
      body: redact(`network error: ${name}: ${message}`, secrets).slice(0, MAX_BODY_CHARS),
    });
  }

  if (!res.ok) {
    throw new ProviderHttpError({
      provider,
      status: res.status,
      body: redact(text, secrets).slice(0, MAX_BODY_CHARS),
      retryAfterMs: parseRetryAfter(res.headers.get("retry-after")),
    });
  }

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ProviderHttpError({ provider, status: 502, body: "invalid JSON in provider response" });
  }
  const parsed = args.schema.safeParse(json);
  if (!parsed.success) {
    throw new ProviderHttpError({
      provider,
      status: 502,
      body: "unexpected provider response shape",
    });
  }
  return parsed.data;
}

export function notConfigured(provider: ProviderId): ProviderHttpError {
  return new ProviderHttpError({ provider, status: 401, body: "API key not configured" });
}
