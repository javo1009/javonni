import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

// Safe runner for the vendors' own CLIs (`claude`, `codex`). Agent prompts embed untrusted
// text, so every call is hardened the same way:
//   - no shell: `spawn(bin, args[])`, never a command string
//   - the whole prompt goes through stdin, never argv (not visible in `ps`, no length limit)
//   - a scrubbed environment (allow-list; no DB URL, session secret, API keys, tokens)
//   - a fresh empty temp directory as cwd, deleted afterwards
//   - hard timeout that kills the child, and a cap on captured output
//   - one process-wide semaphore so parallel child agents cannot spawn dozens of CLIs

export type Env = Record<string, string | undefined>;

export const DEFAULT_CLI_TIMEOUT_MS = 120_000;
export const DEFAULT_CLI_CONCURRENCY = 2;
export const DEFAULT_CLI_MAX_OUTPUT_BYTES = 1_000_000;
export const PROBE_TIMEOUT_MS = 5_000;

// ---------------------------------------------------------------------------------------
// Environment scrubbing

const ENV_ALLOW = new Set(
  [
    "PATH",
    "HOME",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "LANG",
    "TMPDIR",
    "TEMP",
    "TMP",
    "SYSTEMROOT",
    "CODEX_HOME",
    "CLAUDE_CONFIG_DIR",
  ].map((n) => n.toUpperCase()),
);
const ENV_ALLOW_PREFIXES = ["LC_", "XDG_"];

/**
 * Keep only what a CLI needs to find its own login files and run. Everything else
 * (DATABASE_URL, SESSION_SECRET, *_API_KEY, GITHUB_TOKEN, ...) is dropped.
 * Names are compared case-insensitively (Windows).
 */
export function scrubEnv(env: Env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (typeof value !== "string") continue;
    const upper = name.toUpperCase();
    if (ENV_ALLOW.has(upper) || ENV_ALLOW_PREFIXES.some((p) => upper.startsWith(p))) {
      out[name] = value;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------
// Semaphore

export class Semaphore {
  private active = 0;
  private readonly waiters: Array<() => void> = [];
  constructor(private limit: number) {
    this.limit = Math.max(1, Math.floor(limit) || 1);
  }

  setLimit(limit: number): void {
    this.limit = Math.max(1, Math.floor(limit) || 1);
    this.drain();
  }

  get running(): number {
    return this.active;
  }

  get queued(): number {
    return this.waiters.length;
  }

  /** Resolves with a release function once a slot is free. */
  acquire(): Promise<() => void> {
    return new Promise((resolve) => {
      const grant = () => {
        this.active++;
        let released = false;
        resolve(() => {
          if (released) return;
          released = true;
          this.active--;
          this.drain();
        });
      };
      if (this.active < this.limit) grant();
      else this.waiters.push(grant);
    });
  }

  private drain(): void {
    while (this.active < this.limit && this.waiters.length > 0) {
      this.waiters.shift()!();
    }
  }
}

/** Process-wide limiter shared by every CLI provider. */
export const sharedCliSemaphore = new Semaphore(DEFAULT_CLI_CONCURRENCY);

// ---------------------------------------------------------------------------------------
// Child process abstraction (so tests can inject a fake spawner)

type Listener = (...args: never[]) => void;
type Emitter = { on(event: string, listener: Listener): unknown };

export type CliChild = Emitter & {
  stdout: Emitter | null;
  stderr: Emitter | null;
  stdin: (Emitter & { end(data?: string): unknown }) | null;
  kill(signal?: NodeJS.Signals | number): boolean;
};

export type SpawnOptions = {
  cwd: string;
  env: Record<string, string>;
  shell: false;
  stdio: ["pipe", "pipe", "pipe"];
  windowsHide: true;
};

export type SpawnLike = (cmd: string, args: string[], opts: SpawnOptions) => CliChild;

const defaultSpawn: SpawnLike = (cmd, args, opts) =>
  spawn(cmd, args, { ...opts, env: opts.env as NodeJS.ProcessEnv }) as unknown as CliChild;

export type CliRunKind = "not_found" | "timeout" | "output_too_large" | "spawn_failed";

/** Thrown by runCli when the process could not be run to completion. Never carries the prompt or env. */
export class CliRunError extends Error {
  readonly kind: CliRunKind;
  constructor(kind: CliRunKind, message: string) {
    super(message);
    this.name = "CliRunError";
    this.kind = kind;
  }
}

export type RunCliOptions = {
  bin: string;
  args: string[];
  /** The full prompt. Written to the child's stdin and closed. */
  stdin: string;
  /** Parent environment; it is scrubbed here, callers pass it unscrubbed. */
  env: Env;
  timeoutMs?: number;
  maxOutputBytes?: number;
  /** Max parallel CLI processes (updates the shared limiter). */
  concurrency?: number;
  spawnImpl?: SpawnLike;
  semaphore?: Semaphore;
};

export type CliResult = { stdout: string; stderr: string; exitCode: number };

export type RunCli = (opts: RunCliOptions) => Promise<CliResult>;

export const runCli: RunCli = async (opts) => {
  const semaphore = opts.semaphore ?? sharedCliSemaphore;
  if (opts.concurrency !== undefined) semaphore.setLimit(opts.concurrency);
  const release = await semaphore.acquire();
  let cwd: string | null = null;
  try {
    cwd = await mkdtemp(path.join(tmpdir(), "agents-cli-"));
    return await execute(opts, cwd);
  } finally {
    release();
    if (cwd) await rm(cwd, { recursive: true, force: true }).catch(() => undefined);
  }
};

function execute(opts: RunCliOptions, cwd: string): Promise<CliResult> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_CLI_TIMEOUT_MS;
  const maxBytes = opts.maxOutputBytes ?? DEFAULT_CLI_MAX_OUTPUT_BYTES;
  const spawnImpl = opts.spawnImpl ?? defaultSpawn;

  return new Promise<CliResult>((resolve, reject) => {
    let child: CliChild;
    try {
      child = spawnImpl(opts.bin, opts.args, {
        cwd,
        env: scrubEnv(opts.env),
        shell: false,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (err) {
      reject(spawnFailure(err));
      return;
    }

    let settled = false;
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let outBytes = 0;
    let errBytes = 0;

    const killChild = () => {
      try {
        child.kill("SIGKILL");
      } catch {
        // already gone
      }
    };
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const fail = (error: CliRunError) =>
      finish(() => {
        killChild();
        reject(error);
      });

    const timer = setTimeout(
      () => fail(new CliRunError("timeout", `CLI timed out after ${timeoutMs}ms`)),
      timeoutMs,
    );

    const toBuffer = (chunk: Buffer | string) =>
      typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;

    child.stdout?.on("data", ((chunk: Buffer | string) => {
      const buf = toBuffer(chunk);
      outBytes += buf.length;
      if (outBytes > maxBytes) {
        fail(new CliRunError("output_too_large", `CLI output exceeded ${maxBytes} bytes`));
        return;
      }
      outChunks.push(buf);
    }) as Listener);

    child.stderr?.on("data", ((chunk: Buffer | string) => {
      const buf = toBuffer(chunk);
      // stderr is only diagnostic: keep the head, drop the rest instead of failing.
      if (errBytes >= maxBytes) return;
      errChunks.push(buf.subarray(0, maxBytes - errBytes));
      errBytes += buf.length;
    }) as Listener);

    child.on("error", ((err: NodeJS.ErrnoException) => fail(spawnFailure(err))) as Listener);

    child.on("close", ((code: number | null) => {
      finish(() =>
        resolve({
          stdout: Buffer.concat(outChunks).toString("utf8"),
          stderr: Buffer.concat(errChunks).toString("utf8"),
          exitCode: typeof code === "number" ? code : 1,
        }),
      );
    }) as Listener);

    // The prompt goes through stdin only. EPIPE (child exited early) is reported via close/exit code.
    child.stdin?.on("error", (() => undefined) as Listener);
    try {
      child.stdin?.end(opts.stdin);
    } catch {
      // the close handler reports the failure
    }
  });
}

function spawnFailure(err: unknown): CliRunError {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ENOENT") return new CliRunError("not_found", "CLI binary not found");
  // Message only; never the arguments (they could contain a model name, never the prompt, but stay strict).
  return new CliRunError("spawn_failed", `CLI could not be started${code ? ` (${code})` : ""}`);
}

// ---------------------------------------------------------------------------------------
// Binary resolution

type FsProbe = (file: string) => boolean;

const isFile: FsProbe = (file) => {
  try {
    return existsSync(file) && statSync(file).isFile();
  } catch {
    return false;
  }
};

/**
 * Synchronous "is this binary installed?" check: an explicit path, or a lookup through PATH.
 * It never starts a process. On Windows only real executables (.exe/.com) count: Node refuses
 * to spawn .cmd/.bat shims without a shell, and this runner never uses a shell.
 */
export function findBinary(
  bin: string,
  env: Env = process.env,
  opts: { platform?: NodeJS.Platform; isFile?: FsProbe } = {},
): string | null {
  const platform = opts.platform ?? process.platform;
  const probe = opts.isFile ?? isFile;
  const exts = platform === "win32" ? [".exe", ".com"] : [""];
  const pathLib = platform === "win32" ? path.win32 : path.posix;
  const hasSeparator = bin.includes("/") || bin.includes("\\");
  const withExt = (base: string): string | null => {
    for (const ext of exts) {
      const candidate = platform === "win32" && /\.(exe|com)$/i.test(base) ? base : `${base}${ext}`;
      if (probe(candidate)) return candidate;
    }
    return null;
  };
  if (hasSeparator || pathLib.isAbsolute(bin)) return withExt(bin);
  const pathVar =
    env.PATH ?? env.Path ?? Object.entries(env).find(([k]) => k.toUpperCase() === "PATH")?.[1] ?? "";
  const delimiter = platform === "win32" ? ";" : ":";
  for (const dir of pathVar.split(delimiter)) {
    if (!dir) continue;
    const found = withExt(pathLib.join(dir, bin));
    if (found) return found;
  }
  return null;
}

const versionCache = new Map<string, Promise<string | null>>();

/**
 * Run `<bin> --version` once through the same safe runner and cache the answer
 * (version string, or null when the binary is missing/broken). Used by diagnostics.
 */
export function probeBinaryVersion(
  bin: string,
  env: Env,
  run: RunCli = runCli,
  opts: { cache?: boolean } = {},
): Promise<string | null> {
  const useCache = opts.cache !== false && run === runCli;
  const cached = useCache ? versionCache.get(bin) : undefined;
  if (cached) return cached;
  const p = run({ bin, args: ["--version"], stdin: "", env, timeoutMs: PROBE_TIMEOUT_MS })
    .then((r) => (r.exitCode === 0 ? r.stdout.trim().split("\n")[0]?.slice(0, 100) || "unknown" : null))
    .catch(() => null);
  if (useCache) versionCache.set(bin, p);
  return p;
}

/** Test helper. */
export function clearBinaryCaches(): void {
  versionCache.clear();
}

// ---------------------------------------------------------------------------------------
// Settings from env

function positiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

export function readCliSettings(env: Env): {
  timeoutMs: number;
  concurrency: number;
  maxOutputBytes: number;
} {
  return {
    timeoutMs: positiveInt(env.AGENTS_CLI_TIMEOUT_MS, DEFAULT_CLI_TIMEOUT_MS),
    concurrency: positiveInt(env.AGENTS_CLI_CONCURRENCY, DEFAULT_CLI_CONCURRENCY),
    maxOutputBytes: positiveInt(env.AGENTS_CLI_MAX_OUTPUT_BYTES, DEFAULT_CLI_MAX_OUTPUT_BYTES),
  };
}
