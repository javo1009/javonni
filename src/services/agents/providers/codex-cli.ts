import { ProviderHttpError, type LlmProvider, type LlmRequest, type LlmResponse } from "@/domain/agents/types";
import {
  buildCliPrompt,
  cachedLoginCheck,
  estimateTokens,
  isLoginNeeded,
  mapCliFailure,
  mapRunError,
  readModelFromEnv,
  setLoginNeeded,
  type CliLabel,
} from "./cli-common";
import type { CliDeps } from "./claude-cli";
import { findBinary, PROBE_TIMEOUT_MS, readCliSettings, runCli, type Env } from "./cli-runner";

// Adapter for the user's own logged-in `codex` CLI (OpenAI Codex CLI), non-interactive `codex exec`.
// NOT live-tested in the development sandbox (codex is not installed there): flags and the JSONL
// event shapes follow OpenAI's public docs and are parsed defensively. Hardening:
//   --sandbox read-only        no writes, no network for tool commands
//   approval_policy="never"    never stops to ask (non-interactive)
//   shell_environment_policy.inherit="none"   commands the model runs get an empty environment
//   prompt via stdin ("-")     never argv
// Codex cannot disable its shell tool entirely, so the prompt also tells the model not to use it,
// and the process runs in an empty temp directory with a scrubbed environment (see cli-runner.ts).

export const CODEX_LOGIN_HINT =
  "Run `codex login` (use `codex login --device-auth` on a headless server).";

const LABEL: CliLabel = { provider: "openai", cli: "codex", loginCommand: "codex login" };

export function buildCodexArgs(model: string | null): string[] {
  return [
    "exec",
    "--sandbox",
    "read-only",
    "-c",
    'approval_policy="never"',
    "-c",
    'shell_environment_policy.inherit="none"',
    "--skip-git-repo-check",
    "--json",
    "--color",
    "never",
    ...(model ? ["--model", model] : []),
    "-",
  ];
}

export type CodexParsed = {
  message: string | null;
  errors: string[];
  inputTokens: number | null;
  outputTokens: number | null;
};

function asRecord(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function str(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/**
 * Parse `codex exec --json` JSON lines. Handled shapes (last agent message wins):
 *   {"type":"item.completed","item":{"type":"agent_message","text":"..."}}      (current)
 *   {"msg":{"type":"agent_message","message":"..."}}                            (older, wrapped)
 *   {"type":"agent_message","message":"..."}                                    (flat)
 *   {"msg":{"type":"task_complete","last_agent_message":"..."}}
 * Errors: {"type":"error","message"}, {"type":"turn.failed","error":{"message"}}.
 * Usage: {"type":"turn.completed","usage":{"input_tokens","output_tokens"}} (summed over turns).
 * Lines that are not JSON (banners, warnings) are ignored.
 */
export function parseCodexOutput(stdout: string): CodexParsed {
  let message: string | null = null;
  const errors: string[] = [];
  let input: number | null = null;
  let output: number | null = null;

  const handle = (ev: Record<string, unknown>) => {
    const type = str(ev.type);
    if (type === "item.completed" || type === "item.updated") {
      const item = asRecord(ev.item);
      if (item && str(item.type) === "agent_message") {
        const text = str(item.text) ?? str(item.message);
        if (type === "item.completed" && text !== null) message = text;
      }
      return;
    }
    if (type === "agent_message") {
      const text = str(ev.message) ?? str(ev.text);
      if (text !== null) message = text;
      return;
    }
    if (type === "task_complete") {
      const text = str(ev.last_agent_message);
      if (text) message = text;
      return;
    }
    if (type === "error") {
      const m = str(ev.message) ?? str(asRecord(ev.error)?.message);
      if (m) errors.push(m);
      return;
    }
    if (type === "turn.failed") {
      const m = str(asRecord(ev.error)?.message) ?? str(ev.message);
      if (m) errors.push(m);
      return;
    }
    if (type === "turn.completed") {
      const usage = asRecord(ev.usage);
      const i = num(usage?.input_tokens);
      const o = num(usage?.output_tokens);
      if (i !== null) input = (input ?? 0) + i;
      if (o !== null) output = (output ?? 0) + o;
    }
  };

  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    let json: unknown;
    try {
      json = JSON.parse(trimmed);
    } catch {
      continue;
    }
    const ev = asRecord(json);
    if (!ev) continue;
    handle(ev);
    const wrapped = asRecord(ev.msg);
    if (wrapped) handle(wrapped);
  }
  return { message, errors, inputTokens: input, outputTokens: output };
}

export function createCodexCliProvider(env: Env, deps: CliDeps = {}): LlmProvider {
  const bin = env.AGENTS_CODEX_BIN?.trim() || "codex";
  const settings = readCliSettings(env);
  const run = deps.run ?? runCli;
  const now = deps.now ?? (() => new Date());
  const find = deps.find ?? ((b: string, e: Env) => findBinary(b, e));

  return {
    id: "openai",
    transport: "cli",
    loginHint: CODEX_LOGIN_HINT,
    isConfigured: () => find(bin, env) !== null,
    needsLogin: () => isLoginNeeded(LABEL.cli),
    // `codex login status` prints "Logged in using ..." (exit 0) or "Not logged in" (exit 1).
    checkLogin: () => {
      if (find(bin, env) === null) return Promise.resolve(null);
      return cachedLoginCheck(
        LABEL,
        now().getTime(),
        () => run({ bin, args: ["login", "status"], stdin: "", env, timeoutMs: PROBE_TIMEOUT_MS }),
        (r) => {
          const text = `${r.stdout}\n${r.stderr}`;
          if (/not logged in/i.test(text)) return false;
          if (r.exitCode === 0 && /logged in/i.test(text)) return true;
          return null;
        },
      );
    },
    async complete(req: LlmRequest): Promise<LlmResponse> {
      const model = readModelFromEnv(env, "AGENTS_CODEX", req.tier);
      const prompt = buildCliPrompt(req);
      let out;
      try {
        out = await run({
          bin,
          args: buildCodexArgs(model),
          stdin: prompt,
          env,
          timeoutMs: settings.timeoutMs,
          maxOutputBytes: settings.maxOutputBytes,
          concurrency: settings.concurrency,
        });
      } catch (err) {
        throw mapRunError(LABEL, err, settings.timeoutMs);
      }

      const parsed = parseCodexOutput(out.stdout);
      if (out.exitCode !== 0 || (parsed.message === null && parsed.errors.length > 0)) {
        const text = [...parsed.errors, out.stderr].filter(Boolean).join("\n");
        const { error, needsLogin } = mapCliFailure(LABEL, text, now());
        if (needsLogin) setLoginNeeded(LABEL.cli, true);
        throw error;
      }
      if (parsed.message === null) {
        throw new ProviderHttpError({
          provider: "openai",
          status: 502,
          body: "codex CLI returned no agent message",
        });
      }

      setLoginNeeded(LABEL.cli, false);
      return {
        text: parsed.message,
        inputTokens: parsed.inputTokens ?? estimateTokens(prompt.length),
        outputTokens: parsed.outputTokens ?? estimateTokens(parsed.message.length),
        provider: "openai",
        model: model ?? "codex-cli",
      };
    },
  };
}
