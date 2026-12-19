import * as z from "zod";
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
import { findBinary, PROBE_TIMEOUT_MS, readCliSettings, runCli, type Env, type RunCli } from "./cli-runner";

// Adapter for the user's own logged-in `claude` CLI (Claude Code). Opt-in: providers/index.ts only
// creates it when AGENTS_USE_CLAUDE_CLI=1. The CLI runs with NO tools, no MCP servers, no slash
// commands/skills, no user/project settings (so no hooks) and no session persistence; the
// prompt arrives on stdin. See cli-runner.ts for the process-level hardening.

export const CLAUDE_LOGIN_HINT = "Run `claude login` on the machine that runs this app, then reload.";

const LABEL: CliLabel = { provider: "anthropic", cli: "claude", loginCommand: "claude login" };

// Fixed text replacing Claude Code's coding system prompt. Constant, so it is safe in argv.
const CLI_SYSTEM_PROMPT =
  "You are a text-only assistant inside a larger application. You have no tools and cannot run " +
  "commands, read files or browse. Follow the instructions in the user message and output only " +
  "the requested reply.";

export function buildClaudeArgs(model: string | null): string[] {
  return [
    "-p",
    "--output-format",
    "json",
    "--tools",
    "",
    "--no-session-persistence",
    "--strict-mcp-config",
    "--disable-slash-commands",
    "--permission-mode",
    "dontAsk",
    "--setting-sources",
    "",
    "--system-prompt",
    CLI_SYSTEM_PROMPT,
    ...(model ? ["--model", model] : []),
  ];
}

const UsageSchema = z
  .object({
    input_tokens: z.number().optional(),
    output_tokens: z.number().optional(),
    cache_creation_input_tokens: z.number().optional(),
    cache_read_input_tokens: z.number().optional(),
  })
  .optional();

const ResultSchema = z.object({
  type: z.string().optional(),
  is_error: z.boolean().optional(),
  subtype: z.string().optional(),
  result: z.string().optional(),
  usage: UsageSchema,
  modelUsage: z.record(z.string(), z.unknown()).optional(),
});

type ClaudeResult = z.output<typeof ResultSchema>;

/** `--output-format json` prints one result object (older versions: an array of events). */
export function parseClaudeOutput(stdout: string): ClaudeResult | null {
  let json: unknown;
  try {
    json = JSON.parse(stdout.trim());
  } catch {
    return null;
  }
  const candidates = Array.isArray(json) ? [...json].reverse() : [json];
  for (const c of candidates) {
    const parsed = ResultSchema.safeParse(c);
    if (parsed.success && (parsed.data.type === "result" || parsed.data.result !== undefined)) {
      return parsed.data;
    }
  }
  return null;
}

export type CliDeps = {
  run?: RunCli;
  now?: () => Date;
  /** Override the PATH lookup (tests). */
  find?: (bin: string, env: Env) => string | null;
};

export function createClaudeCliProvider(env: Env, deps: CliDeps = {}): LlmProvider {
  const bin = env.AGENTS_CLAUDE_BIN?.trim() || "claude";
  const settings = readCliSettings(env);
  const run = deps.run ?? runCli;
  const now = deps.now ?? (() => new Date());
  const find = deps.find ?? ((b: string, e: Env) => findBinary(b, e));

  return {
    id: "anthropic",
    transport: "cli",
    loginHint: CLAUDE_LOGIN_HINT,
    isConfigured: () => find(bin, env) !== null,
    needsLogin: () => isLoginNeeded(LABEL.cli),
    // `claude auth status` prints JSON like {"loggedIn": true, ...}.
    checkLogin: () => {
      if (find(bin, env) === null) return Promise.resolve(null);
      return cachedLoginCheck(
        LABEL,
        now().getTime(),
        () => run({ bin, args: ["auth", "status"], stdin: "", env, timeoutMs: PROBE_TIMEOUT_MS }),
        (r) => {
          try {
            const j = JSON.parse(r.stdout) as { loggedIn?: unknown };
            return typeof j.loggedIn === "boolean" ? j.loggedIn : null;
          } catch {
            return /not logged in/i.test(`${r.stdout}\n${r.stderr}`) ? false : null;
          }
        },
      );
    },
    async complete(req: LlmRequest): Promise<LlmResponse> {
      const model = readModelFromEnv(env, "AGENTS_CLAUDE", req.tier);
      const prompt = buildCliPrompt(req);
      let out;
      try {
        out = await run({
          bin,
          args: buildClaudeArgs(model),
          stdin: prompt,
          env,
          timeoutMs: settings.timeoutMs,
          maxOutputBytes: settings.maxOutputBytes,
          concurrency: settings.concurrency,
        });
      } catch (err) {
        throw mapRunError(LABEL, err, settings.timeoutMs);
      }

      const parsed = parseClaudeOutput(out.stdout);
      if (out.exitCode !== 0 || parsed?.is_error) {
        const text = [parsed?.result, parsed ? "" : out.stdout, out.stderr].filter(Boolean).join("\n");
        const { error, needsLogin } = mapCliFailure(LABEL, text, now());
        if (needsLogin) setLoginNeeded(LABEL.cli, true);
        throw error;
      }
      if (!parsed || typeof parsed.result !== "string") {
        throw new ProviderHttpError({
          provider: "anthropic",
          status: 502,
          body: "claude CLI returned no result",
        });
      }

      setLoginNeeded(LABEL.cli, false);
      const u = parsed.usage;
      const inputTokens =
        (u?.input_tokens ?? 0) + (u?.cache_creation_input_tokens ?? 0) + (u?.cache_read_input_tokens ?? 0);
      const reportedModel = Object.keys(parsed.modelUsage ?? {})[0];
      return {
        text: parsed.result,
        inputTokens: inputTokens || estimateTokens(prompt.length),
        outputTokens: u?.output_tokens ?? estimateTokens(parsed.result.length),
        provider: "anthropic",
        model: reportedModel ?? model ?? "claude-cli",
      };
    },
  };
}
