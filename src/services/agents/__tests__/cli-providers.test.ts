import { EventEmitter } from "node:events";
import { existsSync, readdirSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { classifyError, cooldownUntil } from "@/domain/agents/failover";
import { ProviderHttpError, type LlmRequest } from "@/domain/agents/types";
import { mapCliFailure, parseResetMs, resetLoginState } from "../providers/cli-common";
import { buildClaudeArgs, createClaudeCliProvider, parseClaudeOutput } from "../providers/claude-cli";
import {
  buildCodexArgs,
  createCodexCliProvider,
  createResearchCodexProvider,
  parseCodexOutput,
} from "../providers/codex-cli";
import {
  CliRunError,
  Semaphore,
  findBinary,
  runCli,
  scrubEnv,
  type CliChild,
  type RunCli,
  type SpawnLike,
  type SpawnOptions,
} from "../providers/cli-runner";
import { createProviders, usesCliTransport } from "../providers";

// ---- fake spawner -----------------------------------------------------------------------

type Behavior =
  | { kind: "reply"; stdout?: string; stderr?: string; code?: number; delayMs?: number }
  | { kind: "hang" }
  | { kind: "enoent" }
  | { kind: "flood"; bytes: number };

type SpawnRecord = {
  cmd: string;
  args: string[];
  opts: SpawnOptions;
  stdin: string;
  killed: boolean;
  cwdExistedAtSpawn: boolean;
  cwdEntriesAtSpawn: string[];
};

function fakeSpawner(behavior: Behavior | ((n: number) => Behavior)) {
  const records: SpawnRecord[] = [];
  let running = 0;
  let maxRunning = 0;
  const spawnImpl: SpawnLike = (cmd, args, opts) => {
    const n = records.length;
    const b = typeof behavior === "function" ? behavior(n) : behavior;
    const child = new EventEmitter() as EventEmitter & {
      stdout: EventEmitter;
      stderr: EventEmitter;
      stdin: EventEmitter & { end(data?: string): void };
      kill(sig?: string): boolean;
    };
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    const rec: SpawnRecord = {
      cmd,
      args,
      opts,
      stdin: "",
      killed: false,
      cwdExistedAtSpawn: existsSync(opts.cwd),
      cwdEntriesAtSpawn: existsSync(opts.cwd) ? readdirSync(opts.cwd) : [],
    };
    records.push(rec);
    let done = false;
    const close = (code: number) => {
      if (done) return;
      done = true;
      running--;
      child.emit("close", code);
    };
    child.kill = () => {
      rec.killed = true;
      if (!done) {
        done = true;
        running--;
      }
      return true;
    };
    child.stdin = Object.assign(new EventEmitter(), {
      end(data?: string) {
        rec.stdin = data ?? "";
        if (b.kind === "reply") {
          setTimeout(() => {
            if (b.stdout) child.stdout.emit("data", Buffer.from(b.stdout));
            if (b.stderr) child.stderr.emit("data", Buffer.from(b.stderr));
            close(b.code ?? 0);
          }, b.delayMs ?? 0);
        } else if (b.kind === "flood") {
          setTimeout(() => child.stdout.emit("data", Buffer.alloc(b.bytes, 97)), 0);
        }
      },
    });
    running++;
    maxRunning = Math.max(maxRunning, running);
    if (b.kind === "enoent") {
      setTimeout(() => {
        running--;
        done = true;
        child.emit("error", Object.assign(new Error("spawn claude ENOENT"), { code: "ENOENT" }));
      }, 0);
    }
    return child as unknown as CliChild;
  };
  return { spawnImpl, records, maxRunning: () => maxRunning };
}

const SECRET_ENV = {
  PATH: "/usr/bin",
  HOME: "/home/someone",
  LANG: "en_US.UTF-8",
  DATABASE_URL: "postgres://u:p@host/db",
  SESSION_SECRET: "super-session-secret",
  ANTHROPIC_API_KEY: "sk-ant-secret-key-value",
  OPENAI_API_KEY: "sk-openai-secret",
  GITHUB_TOKEN: "ghp_abcdefghijklmnopqrstuvwxyz0123456789",
};

const REQ: LlmRequest = {
  tier: "strong",
  system: "You are the Super Agent. SECRET-PROMPT-MARKER",
  messages: [
    { role: "user", content: "hello there" },
    { role: "assistant", content: "hi" },
    { role: "user", content: "second question" },
  ],
  maxTokens: 512,
};

function runWith(spawnImpl: SpawnLike, semaphore = new Semaphore(4)): RunCli {
  return (o) => runCli({ ...o, spawnImpl, semaphore });
}

const claudeOk = (result = "pong", extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    result,
    usage: { input_tokens: 2, cache_creation_input_tokens: 10, cache_read_input_tokens: 8, output_tokens: 5 },
    modelUsage: { "claude-sonnet-5-5": {} },
    ...extra,
  });

// ---- runner -----------------------------------------------------------------------------

beforeEach(() => resetLoginState());

describe("scrubEnv", () => {
  it("keeps only the allow-list (case-insensitive) and LC_/XDG_ prefixes", () => {
    const out = scrubEnv({
      ...SECRET_ENV,
      Path: "C:\\bin",
      SystemRoot: "C:\\Windows",
      LC_ALL: "C",
      XDG_CONFIG_HOME: "/x",
      CODEX_HOME: "/c",
      CLAUDE_CONFIG_DIR: "/d",
      TMPDIR: "/tmp",
      EMPTY: undefined,
    });
    expect(Object.keys(out).sort()).toEqual(
      ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "HOME", "LANG", "LC_ALL", "PATH", "Path", "SystemRoot", "TMPDIR", "XDG_CONFIG_HOME"].sort(),
    );
  });
});

describe("runCli", () => {
  it("runs without a shell, prompt on stdin only, scrubbed env, empty temp cwd", async () => {
    const sp = fakeSpawner({ kind: "reply", stdout: "out", stderr: "err", code: 0 });
    const prompt = "TOP-SECRET-PROMPT; rm -rf / && $(whoami)";
    const res = await runCli({
      bin: "tool",
      args: ["--flag"],
      stdin: prompt,
      env: SECRET_ENV,
      spawnImpl: sp.spawnImpl,
      semaphore: new Semaphore(1),
    });
    expect(res).toEqual({ stdout: "out", stderr: "err", exitCode: 0 });
    const rec = sp.records[0];
    expect(rec.cmd).toBe("tool");
    expect(rec.args).toEqual(["--flag"]);
    expect(rec.opts.shell).toBe(false);
    expect(rec.stdin).toBe(prompt);
    expect(JSON.stringify([rec.cmd, rec.args])).not.toContain("TOP-SECRET");
    // scrubbed env
    const childEnv = rec.opts.env;
    expect(Object.keys(childEnv).sort()).toEqual(["HOME", "LANG", "PATH"]);
    const flat = JSON.stringify(childEnv);
    for (const secret of ["postgres://", "super-session-secret", "sk-ant", "sk-openai", "ghp_"]) {
      expect(flat).not.toContain(secret);
    }
    // empty temp cwd, removed afterwards
    expect(rec.cwdExistedAtSpawn).toBe(true);
    expect(rec.cwdEntriesAtSpawn).toEqual([]);
    expect(rec.opts.cwd).not.toBe(process.cwd());
    expect(existsSync(rec.opts.cwd)).toBe(false);
  });

  it("timeout rejects with kind timeout and kills the child", async () => {
    const sp = fakeSpawner({ kind: "hang" });
    const err = await runCli({
      bin: "x",
      args: [],
      stdin: "p",
      env: {},
      timeoutMs: 30,
      spawnImpl: sp.spawnImpl,
      semaphore: new Semaphore(1),
    }).catch((e) => e);
    expect(err).toBeInstanceOf(CliRunError);
    expect(err.kind).toBe("timeout");
    expect(sp.records[0].killed).toBe(true);
    expect(existsSync(sp.records[0].opts.cwd)).toBe(false);
  });

  it("caps output size and kills the child", async () => {
    const sp = fakeSpawner({ kind: "flood", bytes: 5000 });
    const err = await runCli({
      bin: "x",
      args: [],
      stdin: "p",
      env: {},
      maxOutputBytes: 1000,
      spawnImpl: sp.spawnImpl,
      semaphore: new Semaphore(1),
    }).catch((e) => e);
    expect(err.kind).toBe("output_too_large");
    expect(sp.records[0].killed).toBe(true);
  });

  it("maps ENOENT to not_found", async () => {
    const sp = fakeSpawner({ kind: "enoent" });
    const err = await runCli({
      bin: "nope",
      args: [],
      stdin: "",
      env: {},
      spawnImpl: sp.spawnImpl,
      semaphore: new Semaphore(1),
    }).catch((e) => e);
    expect(err.kind).toBe("not_found");
  });

  it("a synchronous spawn failure becomes spawn_failed", async () => {
    const err = await runCli({
      bin: "x",
      args: [],
      stdin: "",
      env: {},
      spawnImpl: () => {
        throw Object.assign(new Error("boom"), { code: "EINVAL" });
      },
      semaphore: new Semaphore(1),
    }).catch((e) => e);
    expect(err.kind).toBe("spawn_failed");
    expect(String(err.message)).not.toContain("boom");
  });

  it("the semaphore really limits parallel runs", async () => {
    const sp = fakeSpawner({ kind: "reply", stdout: "ok", delayMs: 15 });
    const semaphore = new Semaphore(2);
    await Promise.all(
      Array.from({ length: 7 }, () =>
        runCli({ bin: "x", args: [], stdin: "p", env: {}, spawnImpl: sp.spawnImpl, semaphore }),
      ),
    );
    expect(sp.records).toHaveLength(7);
    expect(sp.maxRunning()).toBe(2);
    expect(semaphore.running).toBe(0);
    expect(semaphore.queued).toBe(0);
  });

  it("releases the slot when a run fails", async () => {
    const semaphore = new Semaphore(1);
    const sp = fakeSpawner({ kind: "enoent" });
    await runCli({ bin: "x", args: [], stdin: "", env: {}, spawnImpl: sp.spawnImpl, semaphore }).catch(() => undefined);
    expect(semaphore.running).toBe(0);
  });
});

describe("findBinary", () => {
  it("searches PATH and honours explicit paths", () => {
    const present = new Set(["/opt/bin/claude", "/custom/codex"]);
    const isFile = (f: string) => present.has(f);
    expect(findBinary("claude", { PATH: "/usr/bin:/opt/bin" }, { platform: "linux", isFile })).toBe("/opt/bin/claude");
    expect(findBinary("codex", { PATH: "/usr/bin" }, { platform: "linux", isFile })).toBeNull();
    expect(findBinary("/custom/codex", {}, { platform: "linux", isFile })).toBe("/custom/codex");
  });

  it("on Windows only accepts .exe/.com (no shell, so no .cmd shims)", () => {
    const present = new Set(["C:\\bin\\claude.cmd", "C:\\bin\\codex.exe"]);
    const isFile = (f: string) => present.has(f);
    expect(findBinary("claude", { Path: "C:\\bin" }, { platform: "win32", isFile })).toBeNull();
    expect(findBinary("codex", { Path: "C:\\bin" }, { platform: "win32", isFile })).toMatch(/codex\.exe$/);
  });
});

// ---- claude adapter ---------------------------------------------------------------------

function claudeProvider(
  behavior: Behavior | ((n: number) => Behavior),
  env: Record<string, string | undefined> = SECRET_ENV,
  now = new Date("2026-12-18T10:00:00Z"),
) {
  const sp = fakeSpawner(behavior);
  const provider = createClaudeCliProvider(env, { run: runWith(sp.spawnImpl), now: () => now, find: () => "/bin/claude" });
  return { sp, provider };
}

describe("claude CLI adapter", () => {
  it("disables tools and everything else, sends the prompt on stdin, never in argv", async () => {
    const { sp, provider } = claudeProvider({ kind: "reply", stdout: claudeOk("the answer") });
    const res = await provider.complete(REQ);
    expect(res).toMatchObject({ text: "the answer", provider: "anthropic", model: "claude-sonnet-5-5", inputTokens: 20, outputTokens: 5 });
    const rec = sp.records[0];
    const a = rec.args;
    expect(rec.cmd).toBe("claude");
    expect(rec.opts.shell).toBe(false);
    expect(a[a.indexOf("--tools") + 1]).toBe("");
    expect(a).toEqual(expect.arrayContaining(["-p", "--no-session-persistence", "--strict-mcp-config", "--disable-slash-commands"]));
    expect(a[a.indexOf("--output-format") + 1]).toBe("json");
    expect(a[a.indexOf("--permission-mode") + 1]).toBe("dontAsk");
    expect(a[a.indexOf("--setting-sources") + 1]).toBe("");
    expect(a).not.toContain("--dangerously-skip-permissions");
    expect(a).not.toContain("--model");
    // prompt only on stdin
    expect(rec.stdin).toContain("SECRET-PROMPT-MARKER");
    expect(rec.stdin).toContain("[user]\nhello there");
    expect(rec.stdin).toContain("[assistant]\nhi");
    expect(rec.stdin).toContain("[user]\nsecond question");
    for (const arg of a) {
      expect(arg).not.toContain("SECRET-PROMPT-MARKER");
      expect(arg).not.toContain("hello there");
    }
  });

  it("never lets parent secrets reach the child, even when set in the parent env", async () => {
    const { sp, provider } = claudeProvider({ kind: "reply", stdout: claudeOk() });
    await provider.complete(REQ);
    const flat = JSON.stringify(sp.records[0].opts.env);
    for (const secret of Object.values(SECRET_ENV).filter((v) => /secret|postgres|ghp_|sk-/.test(v))) {
      expect(flat).not.toContain(secret);
    }
    expect(sp.records[0].opts.env.PATH).toBe("/usr/bin");
    expect(sp.records[0].cwdEntriesAtSpawn).toEqual([]);
  });

  it("passes a model only when configured and well-formed", async () => {
    const a = claudeProvider({ kind: "reply", stdout: claudeOk() }, { ...SECRET_ENV, AGENTS_CLAUDE_MODEL_STRONG: "opus" });
    await a.provider.complete(REQ);
    expect(a.sp.records[0].args.slice(-2)).toEqual(["--model", "opus"]);
    await a.provider.complete({ ...REQ, tier: "fast" });
    expect(a.sp.records[1].args).not.toContain("--model");

    const b = claudeProvider({ kind: "reply", stdout: claudeOk() }, { ...SECRET_ENV, AGENTS_CLAUDE_MODEL_STRONG: "--dangerously-skip-permissions" });
    await b.provider.complete(REQ);
    expect(b.sp.records[0].args).not.toContain("--dangerously-skip-permissions");
  });

  it("estimates tokens when usage is missing and tolerates the array output shape", async () => {
    const arr = JSON.stringify([{ type: "system" }, { type: "result", is_error: false, result: "from array" }]);
    const { provider } = claudeProvider({ kind: "reply", stdout: arr });
    const res = await provider.complete(REQ);
    expect(res.text).toBe("from array");
    expect(res.inputTokens).toBeGreaterThan(0);
    expect(res.outputTokens).toBe(Math.ceil("from array".length / 4));
    expect(res.model).toBe("claude-cli");
    expect(parseClaudeOutput("not json")).toBeNull();
  });

  it("exposes transport, loginHint and checks the binary lazily", () => {
    const { provider } = claudeProvider({ kind: "hang" });
    expect(provider).toMatchObject({ id: "anthropic", transport: "cli" });
    expect(provider.loginHint).toBe("Run `claude login` on the machine that runs this app, then reload.");
    expect(provider.isConfigured()).toBe(true);
    const missing = createClaudeCliProvider({}, { find: () => null });
    expect(missing.isConfigured()).toBe(false);
  });

  it("ENOENT -> status 0 'claude CLI not found'", async () => {
    const { provider } = claudeProvider({ kind: "enoent" });
    const err = (await provider.complete(REQ).catch((e) => e)) as ProviderHttpError;
    expect(err).toBeInstanceOf(ProviderHttpError);
    expect(err.status).toBe(0);
    expect(err.body).toBe("claude CLI not found");
    expect(classifyError("anthropic", err.status, err.body)).toBe("retry");
  });

  it("timeout -> status 0 and the child is killed", async () => {
    const sp = fakeSpawner({ kind: "hang" });
    const provider = createClaudeCliProvider(
      { ...SECRET_ENV, AGENTS_CLI_TIMEOUT_MS: "40" },
      { run: runWith(sp.spawnImpl), find: () => "/bin/claude" },
    );
    const err = (await provider.complete(REQ).catch((e) => e)) as ProviderHttpError;
    expect(err.status).toBe(0);
    expect(err.body).toContain("timed out");
    expect(sp.records[0].killed).toBe(true);
    expect(classifyError("anthropic", err.status, err.body)).toBe("retry");
  });

  it("login errors -> 401 (fatal), needsLogin set, then cleared by the next success", async () => {
    let n = 0;
    const { provider } = claudeProvider(() =>
      n++ === 0
        ? { kind: "reply", stdout: JSON.stringify({ type: "result", is_error: true, result: "Invalid API key · Please run /login" }), code: 1 }
        : { kind: "reply", stdout: claudeOk() },
    );
    expect(provider.needsLogin?.()).toBe(false);
    const err = (await provider.complete(REQ).catch((e) => e)) as ProviderHttpError;
    expect(err.status).toBe(401);
    expect(classifyError("anthropic", err.status, err.body)).toBe("fatal");
    expect(provider.needsLogin?.()).toBe(true);
    await provider.complete(REQ);
    expect(provider.needsLogin?.()).toBe(false);
  });

  it.each([
    "Not logged in · Please run /login",
    "Error: authentication failed",
    "Please log in to continue",
  ])("login text via stderr is recognised: %s", async (text) => {
    const { provider } = claudeProvider({ kind: "reply", stderr: text, code: 1 });
    const err = (await provider.complete(REQ).catch((e) => e)) as ProviderHttpError;
    expect(err.status).toBe(401);
    expect(provider.needsLogin?.()).toBe(true);
  });

  it("usage limit -> 429 with 'usage limit' in the body, exhausted, retryAfterMs from the reset time", async () => {
    const now = new Date("2026-12-18T10:00:00Z");
    const resetEpoch = Math.floor(now.getTime() / 1000) + 3 * 3600;
    const { provider } = claudeProvider(
      {
        kind: "reply",
        stdout: JSON.stringify({ type: "result", is_error: true, result: `Claude AI usage limit reached|${resetEpoch}` }),
        code: 1,
      },
      SECRET_ENV,
      now,
    );
    const err = (await provider.complete(REQ).catch((e) => e)) as ProviderHttpError;
    expect(err.status).toBe(429);
    expect(err.body.toLowerCase()).toContain("usage limit");
    expect(err.retryAfterMs).toBe(3 * 3600 * 1000);
    expect(classifyError("anthropic", err.status, err.body)).toBe("exhausted");
    expect(cooldownUntil(now, err.retryAfterMs).getTime()).toBe(now.getTime() + 3 * 3600 * 1000);
    expect(provider.needsLogin?.()).toBe(false);
  });

  it.each(["5-hour limit reached ∙ resets 3pm", "You have hit your weekly limit", "Quota exceeded for this account"])(
    "limit wording: %s",
    async (text) => {
      const { provider } = claudeProvider({ kind: "reply", stderr: text, code: 1 });
      const err = (await provider.complete(REQ).catch((e) => e)) as ProviderHttpError;
      expect(err.status).toBe(429);
      expect(classifyError("anthropic", err.status, err.body)).toBe("exhausted");
    },
  );

  it("other non-zero exit -> 500 with a truncated stderr that never contains the prompt or secrets", async () => {
    const { provider } = claudeProvider({
      kind: "reply",
      stderr: `boom ${"x".repeat(3000)} sk-ant-secret-key-value ghp_abcdefghijklmnopqrstuvwxyz0123456789`,
      code: 2,
    });
    const err = (await provider.complete(REQ).catch((e) => e)) as ProviderHttpError;
    expect(err.status).toBe(500);
    expect(err.body.length).toBeLessThan(700);
    expect(err.body).not.toContain("SECRET-PROMPT-MARKER");
    expect(err.body).not.toContain("sk-ant-secret-key-value");
    expect(err.body).not.toContain("ghp_");
    expect(classifyError("anthropic", err.status, err.body)).toBe("retry");
  });

  it("unparseable success output -> 502", async () => {
    const { provider } = claudeProvider({ kind: "reply", stdout: "garbage", code: 0 });
    const err = (await provider.complete(REQ).catch((e) => e)) as ProviderHttpError;
    expect(err.status).toBe(502);
  });

  it("many parallel complete() calls respect the concurrency cap", async () => {
    const sp = fakeSpawner({ kind: "reply", stdout: claudeOk(), delayMs: 10 });
    const semaphore = new Semaphore(2);
    const provider = createClaudeCliProvider(
      { ...SECRET_ENV, AGENTS_CLI_CONCURRENCY: "3" },
      { run: (o) => runCli({ ...o, spawnImpl: sp.spawnImpl, semaphore }), find: () => "/bin/claude" },
    );
    await Promise.all(Array.from({ length: 9 }, () => provider.complete(REQ)));
    expect(sp.maxRunning()).toBe(3);
  });
});

// ---- codex adapter ----------------------------------------------------------------------

const jsonl = (...events: unknown[]) => events.map((e) => JSON.stringify(e)).join("\n") + "\n";

function codexProvider(behavior: Behavior | ((n: number) => Behavior), env: Record<string, string | undefined> = SECRET_ENV) {
  const sp = fakeSpawner(behavior);
  const provider = createCodexCliProvider(env, {
    run: runWith(sp.spawnImpl),
    now: () => new Date("2026-12-18T10:00:00Z"),
    find: () => "/bin/codex",
  });
  return { sp, provider };
}

describe("codex CLI adapter", () => {
  it("runs exec read-only, never-ask, JSON, prompt via stdin '-' only", async () => {
    const { sp, provider } = codexProvider({
      kind: "reply",
      stdout: jsonl(
        { type: "thread.started", thread_id: "t" },
        { type: "item.completed", item: { id: "i0", type: "reasoning", text: "thinking" } },
        { type: "item.completed", item: { id: "i1", type: "agent_message", text: "final answer" } },
        { type: "turn.completed", usage: { input_tokens: 100, cached_input_tokens: 0, output_tokens: 7 } },
      ),
    });
    const res = await provider.complete(REQ);
    expect(res).toMatchObject({ text: "final answer", provider: "openai", inputTokens: 100, outputTokens: 7 });
    const rec = sp.records[0];
    expect(rec.cmd).toBe("codex");
    expect(rec.opts.shell).toBe(false);
    expect(rec.args[0]).toBe("exec");
    expect(rec.args[rec.args.indexOf("--sandbox") + 1]).toBe("read-only");
    expect(rec.args).toContain('approval_policy="never"');
    expect(rec.args).toContain("--skip-git-repo-check");
    expect(rec.args).toContain("--json");
    expect(rec.args[rec.args.length - 1]).toBe("-");
    expect(rec.args).not.toContain("--model");
    expect(rec.args).not.toContain("--full-auto");
    expect(rec.args.join(" ")).not.toMatch(/danger|bypass/i);
    expect(rec.stdin).toContain("SECRET-PROMPT-MARKER");
    for (const arg of rec.args) expect(arg).not.toContain("SECRET-PROMPT-MARKER");
    expect(JSON.stringify(rec.opts.env)).not.toMatch(/postgres|super-session|sk-|ghp_/);
    expect(rec.cwdEntriesAtSpawn).toEqual([]);
  });

  it("adds --model only from AGENTS_CODEX_MODEL_*", async () => {
    const { sp, provider } = codexProvider(
      { kind: "reply", stdout: jsonl({ type: "item.completed", item: { type: "agent_message", text: "x" } }) },
      { ...SECRET_ENV, AGENTS_CODEX_MODEL_FAST: "gpt-5.4-mini" },
    );
    await provider.complete({ ...REQ, tier: "fast" });
    const a = sp.records[0].args;
    expect(a[a.indexOf("--model") + 1]).toBe("gpt-5.4-mini");
    expect(a[a.length - 1]).toBe("-");
  });

  it("exposes transport and loginHint", () => {
    const { provider } = codexProvider({ kind: "hang" });
    expect(provider).toMatchObject({ id: "openai", transport: "cli" });
    expect(provider.loginHint).toBe("Run `codex login` (use `codex login --device-auth` on a headless server).");
  });

  describe("output shapes", () => {
    it("current item.completed shape, last message wins, noise lines ignored", () => {
      const p = parseCodexOutput(
        "Reading prompt from stdin...\n" +
          jsonl(
            { type: "item.completed", item: { type: "agent_message", text: "first" } },
            { type: "item.completed", item: { type: "command_execution", command: "ls" } },
            { type: "item.completed", item: { type: "agent_message", text: "second" } },
            { type: "turn.completed", usage: { input_tokens: 5, output_tokens: 2 } },
            { type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } },
          ) +
          "not json {\n",
      );
      expect(p.message).toBe("second");
      expect(p.inputTokens).toBe(6);
      expect(p.outputTokens).toBe(3);
    });

    it("older wrapped msg shape", () => {
      const p = parseCodexOutput(jsonl({ id: "0", msg: { type: "agent_message", message: "wrapped" } }));
      expect(p.message).toBe("wrapped");
    });

    it("flat agent_message and task_complete shapes", () => {
      expect(parseCodexOutput(jsonl({ type: "agent_message", message: "flat" })).message).toBe("flat");
      expect(
        parseCodexOutput(jsonl({ msg: { type: "task_complete", last_agent_message: "done msg" } })).message,
      ).toBe("done msg");
    });

    it("collects error events", () => {
      const p = parseCodexOutput(
        jsonl({ type: "error", message: "e1" }, { type: "turn.failed", error: { message: "e2" } }),
      );
      expect(p.message).toBeNull();
      expect(p.errors).toEqual(["e1", "e2"]);
    });

    it("an empty/whitespace message string is still a message", () => {
      expect(parseCodexOutput(jsonl({ type: "item.completed", item: { type: "agent_message", text: "" } })).message).toBe("");
    });
  });

  it("login error events -> 401 + needsLogin, cleared by success", async () => {
    let n = 0;
    const { provider } = codexProvider(() =>
      n++ === 0
        ? {
            kind: "reply",
            stdout: jsonl({ type: "turn.failed", error: { message: "Not logged in. Run `codex login`." } }),
            code: 1,
          }
        : { kind: "reply", stdout: jsonl({ type: "item.completed", item: { type: "agent_message", text: "hi" } }) },
    );
    const err = (await provider.complete(REQ).catch((e) => e)) as ProviderHttpError;
    expect(err.status).toBe(401);
    expect(err.body).toContain("codex login");
    expect(classifyError("openai", err.status, err.body)).toBe("fatal");
    expect(provider.needsLogin?.()).toBe(true);
    await provider.complete(REQ);
    expect(provider.needsLogin?.()).toBe(false);
  });

  it("usage limit text -> 429 'usage limit' and a relative reset time", async () => {
    const { provider } = codexProvider({
      kind: "reply",
      stdout: jsonl({ type: "error", message: "You've hit your usage limit. Try again in 2 hours 30 minutes." }),
      code: 1,
    });
    const err = (await provider.complete(REQ).catch((e) => e)) as ProviderHttpError;
    expect(err.status).toBe(429);
    expect(err.body.toLowerCase()).toContain("usage limit");
    expect(err.retryAfterMs).toBe((2 * 60 + 30) * 60_000);
    expect(classifyError("openai", err.status, err.body)).toBe("exhausted");
  });

  it("generic failure -> 500; no message and no error -> 502; ENOENT -> 0", async () => {
    const a = codexProvider({ kind: "reply", stderr: "segfault", code: 139 });
    expect(((await a.provider.complete(REQ).catch((e) => e)) as ProviderHttpError).status).toBe(500);
    const b = codexProvider({ kind: "reply", stdout: "", code: 0 });
    expect(((await b.provider.complete(REQ).catch((e) => e)) as ProviderHttpError).status).toBe(502);
    const c = codexProvider({ kind: "enoent" });
    const err = (await c.provider.complete(REQ).catch((e) => e)) as ProviderHttpError;
    expect(err.status).toBe(0);
    expect(err.body).toBe("codex CLI not found");
  });
});

describe("research Codex CLI", () => {
  const signedIn: Behavior = { kind: "reply", stderr: "Logged in using ChatGPT\n" };
  const message = { type: "item.completed", item: { type: "agent_message", text: "research" } };
  function setup(behavior: (n: number) => Behavior) {
    const sp = fakeSpawner(behavior);
    const deps = { run: runWith(sp.spawnImpl), find: () => "/bin/codex" };
    const provider = createResearchCodexProvider({ ...SECRET_ENV, CODEX_API_KEY: "test-key" }, deps);
    return { provider, records: sp.records, deps };
  }

  it("requires a ChatGPT login independently of the chat login cache", async () => {
    const { provider, records, deps } = setup(() => ({ kind: "reply", stderr: "Logged in using an API key" }));
    expect(await createCodexCliProvider({}, deps).checkLogin?.()).toBe(true);
    expect(await provider.checkLogin?.()).toBe(false);
    await expect(provider.complete(REQ)).rejects.toMatchObject({ status: 401 });
    for (const record of records) {
      expect(record.args).toEqual(["login", "status"]);
      expect(record.stdin).toBe("");
      expect(record.opts.env).not.toHaveProperty("CODEX_API_KEY");
      expect(record.opts.env).not.toHaveProperty("OPENAI_API_KEY");
    }
  });

  it("rechecks authorization at execution even if the worker just polled", async () => {
    const { provider, records } = setup((n) => n === 0 ? signedIn : { kind: "reply", code: 1 });
    expect(await provider.checkLogin?.()).toBe(true);
    await expect(provider.complete(REQ)).rejects.toMatchObject({ status: 401 });
    expect(records.every((record) => record.stdin === "")).toBe(true);
  });

  it("uses a restricted ephemeral session and distinguishes reported usage from estimates", async () => {
    const usage = { type: "turn.completed", usage: { input_tokens: 50, output_tokens: 4 } };
    const { provider, records } = setup((n) =>
      n % 2 === 0 ? signedIn : { kind: "reply", stdout: n === 1 ? jsonl(message, usage) : jsonl(message) },
    );
    expect(await provider.complete(REQ)).toMatchObject({ inputTokens: 50, outputTokens: 4, estimated: false });
    expect(await provider.complete(REQ)).toMatchObject({ outputTokens: 2, estimated: true });
    const record = records[1];
    expect(record.args).toEqual(expect.arrayContaining(["--ephemeral", "--ignore-user-config", "read-only"]));
    expect(record.args).toContain('web_search="disabled"');
    for (const feature of [
      "shell_tool", "unified_exec", "code_mode_host", "browser_use", "computer_use",
      "apps", "plugins", "hooks", "multi_agent",
    ]) {
      expect(record.args[record.args.indexOf(feature) - 1]).toBe("--disable");
    }
    expect(record.stdin).toContain("SECRET-PROMPT-MARKER");
    expect(JSON.stringify(record.opts.env)).not.toMatch(/test-key|sk-|ghp_|super-session|postgres/);
  });

  it("rejects tool events even if the CLI returns a final message", async () => {
    const tool = { type: "item.started", item: { type: "command_execution" } };
    const { provider } = setup((n) => n === 0 ? signedIn : { kind: "reply", stdout: jsonl(tool, message) });
    await expect(provider.complete(REQ)).rejects.toMatchObject({ status: 502 });
  });

  it("discards diagnostics when the login expires and marks the session unavailable", async () => {
    const failure = { type: "turn.failed", error: { message: "401 unauthorized Secret research material" } };
    const { provider } = setup((n) => n === 0 ? signedIn : { kind: "reply", stdout: jsonl(message, failure) });
    await expect(provider.complete(REQ)).rejects.toMatchObject({ status: 401, body: provider.loginHint });
    expect(provider.needsLogin?.()).toBe(true);
    // The worker can distinguish a rejected token from signing out and back in.
    expect(await provider.checkLogin?.()).toBe(true);
  });
});

// ---- arg builders (belt and braces) ------------------------------------------------------

describe("argument builders", () => {
  it("never include a prompt-bearing or permissive flag", () => {
    for (const args of [buildClaudeArgs(null), buildCodexArgs(null)]) {
      const joined = args.join(" ");
      expect(joined).not.toMatch(/dangerously|bypass|--yolo|full-auto|danger-full-access/);
    }
  });
});

// ---- reset parsing -----------------------------------------------------------------------

describe("parseResetMs", () => {
  const now = new Date(2026, 11, 18, 10, 0, 0); // local time
  it("relative durations", () => {
    expect(parseResetMs("try again in 3 days 2 hours 5 minutes", now)).toBe(
      3 * 86_400_000 + 2 * 3_600_000 + 5 * 60_000,
    );
    expect(parseResetMs("please retry in 45 seconds", now)).toBe(45_000);
  });
  it("clock time rolls over to tomorrow", () => {
    expect(parseResetMs("limit reached ∙ resets 3pm", now)).toBe(5 * 3_600_000);
    expect(parseResetMs("limit reached ∙ resets 9:30am", now)).toBe(23.5 * 3_600_000);
  });
  it("absolute date and unparseable text", () => {
    const ms = parseResetMs("You can try again at Dec 20th, 2026 3:00 PM.", now);
    expect(ms).toBeGreaterThan(0);
    expect(parseResetMs("nothing useful", now)).toBeNull();
  });
  it("ignores absurd values", () => {
    expect(parseResetMs("try again in 9999 days", now)).toBeNull();
  });
});

// ---- provider selection ------------------------------------------------------------------

describe("createProviders transport selection", () => {
  const find = () => "/bin/x";
  const cliDeps = { find };

  it("fake wins over everything", () => {
    const ps = createProviders(
      { AGENTS_FAKE_PROVIDER: "1", ANTHROPIC_API_KEY: "k", AGENTS_USE_CLAUDE_CLI: "1" },
      undefined,
      cliDeps,
    );
    expect(ps.map((p) => [p.id, p.transport])).toEqual([
      ["anthropic", "fake"],
      ["openai", "fake"],
    ]);
    expect(usesCliTransport(ps)).toBe(false);
  });

  it("an API key beats the CLI", () => {
    const ps = createProviders(
      { ANTHROPIC_API_KEY: "sk-a", OPENAI_API_KEY: "sk-o", AGENTS_USE_CLAUDE_CLI: "1" },
      undefined,
      cliDeps,
    );
    expect(ps.map((p) => p.transport)).toEqual(["api", "api"]);
    expect(usesCliTransport(ps)).toBe(false);
  });

  it("Claude CLI is opt-in; Codex CLI is automatic", () => {
    const off = createProviders({}, undefined, cliDeps);
    expect(off[0]).toMatchObject({ id: "anthropic", transport: "api" });
    expect(off[0].isConfigured()).toBe(false);
    expect(off[1]).toMatchObject({ id: "openai", transport: "cli" });
    expect(off[1].isConfigured()).toBe(true);
    expect(usesCliTransport(off)).toBe(true);

    const on = createProviders({ AGENTS_USE_CLAUDE_CLI: "1" }, undefined, cliDeps);
    expect(on[0]).toMatchObject({ id: "anthropic", transport: "cli" });
    expect(on[0].isConfigured()).toBe(true);

    for (const v of ["0", "true", "", undefined]) {
      expect(createProviders({ AGENTS_USE_CLAUDE_CLI: v }, undefined, cliDeps)[0].transport).toBe("api");
    }
  });

  it("missing binaries are unconfigured, and do not count as CLI transport", () => {
    const ps = createProviders({ AGENTS_USE_CLAUDE_CLI: "1" }, undefined, { find: () => null });
    expect(ps.every((p) => !p.isConfigured())).toBe(true);
    expect(usesCliTransport(ps)).toBe(false);
  });

  it("binary overrides are honoured", async () => {
    const seen: string[] = [];
    const run = vi.fn(async (o: { bin: string }) => {
      seen.push(o.bin);
      return { stdout: claudeOk(), stderr: "", exitCode: 0 };
    });
    const p = createClaudeCliProvider({ AGENTS_CLAUDE_BIN: "/opt/claude-x" }, { run: run as unknown as RunCli, find: () => "/opt/claude-x" });
    await p.complete(REQ);
    expect(seen).toEqual(["/opt/claude-x"]);
  });
});

describe("login status check (checkLogin)", () => {
  const ok = (stdout: string, exitCode = 0) => async () => ({ stdout, stderr: "", exitCode });
  const find = () => "/usr/bin/x";

  it("claude: reads loggedIn from `claude auth status` JSON and updates needsLogin", async () => {
    const p = createClaudeCliProvider({}, { run: ok('{"loggedIn": false}'), find } as never);
    expect(await p.checkLogin?.()).toBe(false);
    expect(p.needsLogin?.()).toBe(true);
    resetLoginState();
    const q = createClaudeCliProvider({}, { run: ok('{"loggedIn": true, "authMethod": "oauth_token"}'), find } as never);
    expect(await q.checkLogin?.()).toBe(true);
    expect(q.needsLogin?.()).toBe(false);
  });

  it("codex: the real `codex login status` outputs", async () => {
    const out = createCodexCliProvider({}, { run: ok("Not logged in\n", 1), find } as never);
    expect(await out.checkLogin?.()).toBe(false);
    expect(out.needsLogin?.()).toBe(true);
    resetLoginState();
    const inn = createCodexCliProvider({}, { run: ok("Logged in using ChatGPT\n"), find } as never);
    expect(await inn.checkLogin?.()).toBe(true);
    expect(inn.needsLogin?.()).toBe(false);
  });

  it("unknown output or a failing check says null and changes nothing", async () => {
    const weird = createCodexCliProvider({}, { run: ok("something else", 0), find } as never);
    expect(await weird.checkLogin?.()).toBeNull();
    resetLoginState();
    const boom = createClaudeCliProvider({}, { run: (async () => { throw new Error("spawn failed"); }) as never, find } as never);
    expect(await boom.checkLogin?.()).toBeNull();
    expect(boom.needsLogin?.()).toBe(false);
  });

  it("does not run the check when the binary is missing", async () => {
    const run = vi.fn();
    const p = createCodexCliProvider({}, { run: run as never, find: () => null } as never);
    expect(await p.checkLogin?.()).toBeNull();
    expect(run).not.toHaveBeenCalled();
  });

  it("the real codex wording for a missing login is classified as login-needed and fatal", () => {
    const text = "WARNING: proceeding, even though we could not create PATH aliases\nError: Not logged in. Run `codex login` or set CODEX_API_KEY.";
    const r = mapCliFailure({ provider: "openai", cli: "codex", loginCommand: "codex login" }, text, new Date());
    expect(r.needsLogin).toBe(true);
    expect(classifyError("openai", r.error.status, r.error.body)).toBe("fatal");
  });
});
