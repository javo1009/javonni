import { classifyError } from "../src/domain/agents/failover";
import { PROVIDERS, ProviderHttpError, type LlmProvider, type ProviderId } from "../src/domain/agents/types";
import { runCli } from "../src/services/agents/providers/cli-runner";
import { createProviders } from "../src/services/agents/providers";

// Checks that each agent provider is installed, logged in and answering.
//   npm run agents:doctor              # checks setup and makes ONE tiny live call per provider
//   npm run agents:doctor -- --no-call # setup check only, no model call (uses no quota)
// Needs no database. Never prints API keys. Exit code 0 when at least one provider is ok.

type Env = Record<string, string | undefined>;

const CALL_TIMEOUT_MS = 60_000;
const VERSION_TIMEOUT_MS = 5_000;

const INFO: Record<
  ProviderId,
  { name: string; keyVar: string; defaultBin: string; binVar: string; install: string; login: string; loginNote?: string }
> = {
  anthropic: {
    name: "Anthropic (Claude)",
    keyVar: "ANTHROPIC_API_KEY",
    defaultBin: "claude",
    binVar: "AGENTS_CLAUDE_BIN",
    install: "npm install -g @anthropic-ai/claude-code",
    login: "claude login",
  },
  openai: {
    name: "OpenAI (Codex)",
    keyVar: "OPENAI_API_KEY",
    defaultBin: "codex",
    binVar: "AGENTS_CODEX_BIN",
    install: "npm install -g @openai/codex",
    login: "codex login",
    loginNote: " (on a headless server: codex login --device-auth)",
  },
};

const hasValue = (v: string | undefined) => (v?.trim() ?? "") !== "";
const truncate = (s: string, n = 300) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n)}...` : t;
};

async function cliVersion(env: Env, id: ProviderId): Promise<string | null> {
  const info = INFO[id];
  const bin = env[info.binVar]?.trim() || info.defaultBin;
  try {
    const r = await runCli({
      bin,
      args: ["--version"],
      stdin: "",
      env: process.env,
      timeoutMs: VERSION_TIMEOUT_MS,
      maxOutputBytes: 10_000,
    });
    if (r.exitCode !== 0) return null;
    return truncate(r.stdout || r.stderr, 80) || "(unknown version)";
  } catch {
    return null;
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, id: ProviderId): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new ProviderHttpError({ provider: id, status: 0, body: "timeout" })),
      ms,
    );
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

type Verdict = { ok: boolean; line: string };

function explain(id: ProviderId, provider: LlmProvider, e: unknown): Verdict {
  const info = INFO[id];
  if (!(e instanceof ProviderHttpError)) {
    return { ok: false, line: `other error: ${truncate(e instanceof Error ? e.message : String(e))}` };
  }
  const cls = classifyError(id, e.status, e.body);
  if (e.status === 0 && /not found|ENOENT|not installed/i.test(e.body)) {
    return { ok: false, line: `not installed. Install: ${info.install}` };
  }
  if (e.status === 401 || (e.status === 403 && provider.transport === "cli")) {
    return {
      ok: false,
      line:
        provider.transport === "cli"
          ? `needs login. Run: ${info.login}${info.loginNote ?? ""} as the same OS user that runs this app`
          : `rejected the API key (${e.status}). Check ${info.keyVar}.`,
    };
  }
  if (cls === "exhausted") {
    const until = e.retryAfterMs ? new Date(Date.now() + e.retryAfterMs).toLocaleString() : "unknown time";
    return { ok: false, line: `usage limit until ${until}${e.status ? ` (status ${e.status})` : ""}` };
  }
  if (e.status === 0) return { ok: false, line: `no answer in time or no network (${truncate(e.body, 120)})` };
  return { ok: false, line: `other error (status ${e.status}): ${truncate(e.body)}` };
}

async function checkProvider(id: ProviderId, provider: LlmProvider | undefined, env: Env, call: boolean): Promise<Verdict> {
  const info = INFO[id];
  console.log(`\n${info.name}`);
  const keyPresent = hasValue(env[info.keyVar]);
  console.log(`  ${info.keyVar}: ${keyPresent ? "set (value not shown)" : "not set"}`);
  const version = await cliVersion(env, id);
  console.log(`  ${info.defaultBin} CLI: ${version ?? "not found on PATH"}`);
  if (id === "anthropic") {
    console.log(`  AGENTS_USE_CLAUDE_CLI: ${env.AGENTS_USE_CLAUDE_CLI === "1" ? "1 (Claude CLI allowed)" : "not 1 (Claude CLI is opt-in)"}`);
  }

  if (!provider || !provider.isConfigured()) {
    console.log("  transport: none");
    const hints =
      id === "anthropic"
        ? [
            version
              ? `the claude CLI is installed: run \`${info.login}\` if needed and set AGENTS_USE_CLAUDE_CLI=1 (opt-in, see README "Limits and policy")`
              : `install the Claude Code CLI (${info.install}), run \`${info.login}\`, and set AGENTS_USE_CLAUDE_CLI=1`,
            `set ${info.keyVar}`,
          ]
        : [`install the Codex CLI (${info.install}) and run \`${info.login}\`${info.loginNote ?? ""}`, `set ${info.keyVar}`];
    const verdict: Verdict = { ok: false, line: `not configured. To use it: ${hints.join(", or ")}.` };
    console.log(`  verdict: ${verdict.line}`);
    return verdict;
  }

  console.log(`  transport: ${provider.transport === "cli" ? "cli (logged-in CLI)" : provider.transport === "api" ? "api (API key)" : provider.transport}`);
  if (!call) {
    console.log("  verdict: configured (live call skipped by --no-call)");
    return { ok: true, line: "configured" };
  }

  process.stdout.write("  test call: ");
  const started = Date.now();
  try {
    const res = await withTimeout(
      provider.complete({
        tier: "fast",
        system: "You are a connectivity check. Answer with exactly one word.",
        messages: [{ role: "user", content: "Reply with the single word: ok" }],
        maxTokens: 16,
      }),
      CALL_TIMEOUT_MS,
      id,
    );
    const ms = Date.now() - started;
    console.log(`${ms} ms, model ${res.model}, answered "${truncate(res.text, 40)}"`);
    console.log("  verdict: ok");
    return { ok: true, line: "ok" };
  } catch (e) {
    console.log(`${Date.now() - started} ms`);
    const verdict = explain(id, provider, e);
    console.log(`  verdict: ${verdict.line}`);
    return verdict;
  }
}

async function main() {
  const call = !process.argv.includes("--no-call");
  // The CLI adapter's own timeout should not outlast ours.
  const env: Env = { ...process.env };
  if (!hasValue(env.AGENTS_CLI_TIMEOUT_MS)) env.AGENTS_CLI_TIMEOUT_MS = String(CALL_TIMEOUT_MS);
  if (env.AGENTS_FAKE_PROVIDER === "1") console.log("AGENTS_FAKE_PROVIDER=1: checking the deterministic test providers only.");

  const providers = createProviders(env);
  const verdicts: Verdict[] = [];
  for (const id of PROVIDERS) {
    verdicts.push(await checkProvider(id, providers.find((p) => p.id === id), env, call));
  }

  const okCount = verdicts.filter((v) => v.ok).length;
  console.log(`\n${okCount} of ${PROVIDERS.length} providers ${call ? "ok" : "configured"}.`);
  if (okCount === 0) console.log("Nothing usable yet: fix at least one provider above, then run this again.");
  process.exit(okCount > 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(`agents:doctor failed: ${truncate(e instanceof Error ? e.message : String(e))}`);
  process.exit(1);
});
