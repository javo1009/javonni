import { ProviderHttpError, type LlmRequest, type ProviderId } from "@/domain/agents/types";
import { CliRunError, type Env } from "./cli-runner";

// Pieces shared by the Claude and Codex CLI adapters: prompt building, failure mapping,
// reset-time parsing. Error bodies built here never contain the prompt or env values.

const MAX_SNIPPET_CHARS = 500;

/** Only plain model names may reach argv (no flags, no spaces). */
export function safeModelArg(raw: string | undefined): string | null {
  const v = raw?.trim();
  return v && /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,99}$/.test(v) ? v : null;
}

export function estimateTokens(chars: number): number {
  return Math.ceil(chars / 4);
}

/**
 * Flatten an LlmRequest into one stdin text. The system prompt and the transcript are in
 * clearly delimited blocks and the model is told to answer with the reply only.
 */
export function buildCliPrompt(req: LlmRequest): string {
  const transcript = req.messages
    .map((m) => `[${m.role === "assistant" ? "assistant" : "user"}]\n${m.content}`)
    .join("\n\n");
  return [
    "<system_instructions>",
    req.system,
    "</system_instructions>",
    "",
    "<conversation>",
    transcript,
    "</conversation>",
    "",
    "Reply as the assistant to the conversation above, following the system instructions exactly.",
    "Output only the reply text itself. You have no tools: do not run commands, read files or browse.",
  ].join("\n");
}

export function readModelFromEnv(env: Env, prefix: string, tier: LlmRequest["tier"]): string | null {
  return safeModelArg(env[`${prefix}_MODEL_${tier === "strong" ? "STRONG" : "FAST"}`]);
}

// ---------------------------------------------------------------------------------------
// Failure classification of CLI text

const LIMIT_RE =
  /usage limit|limit reached|reached (?:your|the) [\w -]{0,30}limit|hit your [\w -]{0,30}limit|\b(?:5-hour|five-hour|weekly|session|daily) limit|\bquota\b|rate.?limit[\s\S]{0,120}reset|reset[\s\S]{0,120}rate.?limit|exceeded[\s\S]{0,40}(?:limit|quota)/i;

const LOGIN_RE =
  /not logged in|not signed in|not authenticated|please (?:run )?[`'"]?\/?(?:log ?in|sign ?in)|run [`'"]?(?:\/login|claude (?:auth )?login|codex login)|login required|log ?in required|authentication[\s_-]*(?:required|failed|error)|invalid (?:api key|authentication|credentials)|unauthorized|failed to authenticate|oauth token (?:has )?expired|token (?:has )?expired|\b401\b/i;

const RATE_RE = /rate.?limit|too many requests|\b429\b|overloaded/i;

export type CliFailureKind = "login" | "limit" | "other";

export function classifyCliText(text: string): CliFailureKind {
  // Limit text first: "usage limit ... please log in to upgrade" must stay a limit.
  if (LIMIT_RE.test(text)) return "limit";
  if (LOGIN_RE.test(text)) return "login";
  return "other";
}

const UNIT_MS: Record<string, number> = {
  d: 86_400_000,
  day: 86_400_000,
  days: 86_400_000,
  h: 3_600_000,
  hr: 3_600_000,
  hrs: 3_600_000,
  hour: 3_600_000,
  hours: 3_600_000,
  m: 60_000,
  min: 60_000,
  mins: 60_000,
  minute: 60_000,
  minutes: 60_000,
  s: 1000,
  sec: 1000,
  secs: 1000,
  second: 1000,
  seconds: 1000,
};

const MAX_RESET_MS = 30 * 86_400_000;

/**
 * Best-effort parse of "when does the limit lift" out of CLI text. Understands:
 * `...limit reached|1731000000` (epoch seconds), "try again in 2 hours 5 minutes",
 * "resets 3pm" / "resets at 3:30 pm" (local time), "try again at Dec 20th, 2026 3:00 PM".
 * Returns milliseconds from `now`, or null when nothing sensible was found.
 */
export function parseResetMs(text: string, now: Date): number | null {
  const bound = (ms: number): number | null => (ms > 0 && ms <= MAX_RESET_MS ? Math.round(ms) : null);

  const epoch = /\|(\d{10})\b/.exec(text);
  if (epoch) {
    const ms = Number(epoch[1]) * 1000 - now.getTime();
    const b = bound(ms);
    if (b !== null) return b;
  }

  const rel = /(?:in|after)\s+((?:\d+\s*[a-z]+\b[\s,]*(?:and\s+)?)+)/i.exec(text);
  if (rel) {
    let total = 0;
    for (const m of rel[1].matchAll(/(\d+)\s*([a-z]+)/gi)) {
      const unit = UNIT_MS[m[2].toLowerCase()];
      if (unit) total += Number(m[1]) * unit;
    }
    const b = bound(total);
    if (b !== null) return b;
  }

  const clock = /reset[s]?\s*(?:at|by)?\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i.exec(text);
  if (clock) {
    let hour = Number(clock[1]) % 12;
    if (clock[3].toLowerCase() === "pm") hour += 12;
    const at = new Date(now);
    at.setHours(hour, clock[2] ? Number(clock[2]) : 0, 0, 0);
    if (at.getTime() <= now.getTime()) at.setDate(at.getDate() + 1);
    const b = bound(at.getTime() - now.getTime());
    if (b !== null) return b;
  }

  const abs = /(?:try again|resets?|available)\s+(?:at|on)\s+([^.\n|]{6,60})/i.exec(text);
  if (abs) {
    const parsed = Date.parse(abs[1].replace(/(\d)(st|nd|rd|th)\b/gi, "$1").trim());
    if (!Number.isNaN(parsed)) {
      const b = bound(parsed - now.getTime());
      if (b !== null) return b;
    }
  }
  return null;
}

/** Strip anything that looks like a credential, collapse whitespace, truncate. */
export function safeSnippet(text: string): string {
  return text
    .replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}/g, "[redacted]")
    .replace(/\bgh[pousr]_[A-Za-z0-9]{16,}/g, "[redacted]")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [redacted]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_SNIPPET_CHARS);
}

// "Needs login" is learned from a failed call and must survive across provider objects:
// the admin page builds new providers on every request, so per-instance state would never show.
const loginState = new Map<string, boolean>();
export const setLoginNeeded = (cli: string, needed: boolean): void => void loginState.set(cli, needed);
export const isLoginNeeded = (cli: string): boolean => loginState.get(cli) === true;
/** Test helper. */
export const resetLoginState = (): void => {
  loginState.clear();
  loginChecks.clear();
};

const LOGIN_CHECK_TTL_MS = 30_000;
const loginChecks = new Map<string, { at: number; value: Promise<boolean | null> }>();

/**
 * Run a CLI's own "am I logged in?" command at most once per 30 s and remember the answer
 * (also as the process-wide needs-login flag). `parse` gets exit code + output and returns
 * true/false, or null when the output is not understood.
 */
export function cachedLoginCheck(
  label: { cli: string },
  nowMs: number,
  runCheck: () => Promise<{ exitCode: number; stdout: string; stderr: string }>,
  parse: (r: { exitCode: number; stdout: string; stderr: string }) => boolean | null,
  refresh = false,
): Promise<boolean | null> {
  const hit = loginChecks.get(label.cli);
  if (!refresh && hit && nowMs - hit.at < LOGIN_CHECK_TTL_MS) return hit.value;
  const value = runCheck()
    .then(parse)
    .catch(() => null)
    .then((loggedIn) => {
      if (loggedIn !== null) setLoginNeeded(label.cli, !loggedIn);
      return loggedIn;
    });
  loginChecks.set(label.cli, { at: nowMs, value });
  return value;
}

export type CliLabel = { provider: ProviderId; cli: "claude" | "codex"; loginCommand: string };

/** Map a runner failure (could not run to completion) to the error the router understands. */
export function mapRunError(label: CliLabel, err: unknown, timeoutMs: number): ProviderHttpError {
  if (err instanceof CliRunError) {
    switch (err.kind) {
      case "not_found":
        return new ProviderHttpError({ provider: label.provider, status: 0, body: `${label.cli} CLI not found` });
      case "timeout":
        return new ProviderHttpError({
          provider: label.provider,
          status: 0,
          body: `${label.cli} CLI timed out after ${timeoutMs}ms`,
        });
      case "output_too_large":
        return new ProviderHttpError({
          provider: label.provider,
          status: 500,
          body: `${label.cli} CLI output exceeded the size limit`,
        });
      default:
        return new ProviderHttpError({
          provider: label.provider,
          status: 500,
          body: `${label.cli} CLI could not be started`,
        });
    }
  }
  return new ProviderHttpError({
    provider: label.provider,
    status: 500,
    body: `${label.cli} CLI failed unexpectedly`,
  });
}

/**
 * Map the text a CLI printed when it reported an error (or exited non-zero) to a
 * ProviderHttpError. `needsLogin` tells the adapter to raise its login flag.
 */
export function mapCliFailure(
  label: CliLabel,
  text: string,
  now: Date,
): { error: ProviderHttpError; needsLogin: boolean } {
  const snippet = safeSnippet(text) || "no output";
  const kind = classifyCliText(text);
  if (kind === "login") {
    return {
      needsLogin: true,
      error: new ProviderHttpError({
        provider: label.provider,
        status: 401,
        body: `${label.cli} CLI is not logged in (run \`${label.loginCommand}\`): ${snippet}`,
      }),
    };
  }
  if (kind === "limit") {
    return {
      needsLogin: false,
      error: new ProviderHttpError({
        provider: label.provider,
        status: 429,
        body: `usage limit reached: ${snippet}`,
        retryAfterMs: parseResetMs(text, now),
      }),
    };
  }
  if (RATE_RE.test(text)) {
    // Plain rate limiting without quota wording: transient, try the next provider now.
    return {
      needsLogin: false,
      error: new ProviderHttpError({
        provider: label.provider,
        status: 429,
        body: `${label.cli} CLI rate limited: ${snippet}`,
        retryAfterMs: parseResetMs(text, now),
      }),
    };
  }
  return {
    needsLogin: false,
    error: new ProviderHttpError({
      provider: label.provider,
      status: 500,
      body: `${label.cli} CLI failed: ${snippet}`,
    }),
  };
}
