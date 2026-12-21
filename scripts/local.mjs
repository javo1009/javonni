// Standalone Windows launcher. Only load third-party modules after npm ci.
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const windows = process.platform === "win32";
const live = process.argv.includes("--codex");
const check = process.argv.includes("--check");
const home = join(process.env.AW_HOME, live ? "codex" : "demo");
const data = join(home, "pg16");
const bin = windows ? resolve("node_modules/@embedded-postgres/windows-x64/native/bin") : process.env.AW_PG_BIN;
const dbPort = live ? 55436 : 55435;
const port = windows ? 3000 : 3091;
const host = "127.0.0.1";
const url = `http://${host}:${port}`;
const next = "node_modules/next/dist/bin/next";
const children = [];
let dbRunning = false;
let stopping = false;

function run(file, args, options = {}) {
  const result = spawnSync(file, args, { stdio: "inherit", ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${file} ${args[0]} failed (exit ${result.status}).`);
}

function pg(command, ...args) {
  run(join(bin, windows ? command + ".exe" : command), ["-D", data, ...args]);
}

function secret(name) {
  const path = join(home, name);
  if (!existsSync(path)) writeFileSync(path, randomBytes(32).toString("hex"), { mode: 0o600, flag: "wx" });
  return readFileSync(path, "utf8").trim();
}

function cached(path, value) {
  return existsSync(path) && readFileSync(path, "utf8") === value;
}

function install() {
  const marker = "node_modules/.agent-world";
  const hash = createHash("sha256").update(readFileSync("package-lock.json")).digest("hex");
  if (cached(marker, hash) && existsSync(next) && existsSync(join(bin, windows ? "initdb.exe" : "initdb"))) return;
  console.log("Installing packages. The first start can take several minutes...");
  const args = ["ci", "--include=dev", "--include=optional", "--no-audit", "--no-fund"];
  if (windows) run(process.execPath, [join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js"), ...args]);
  else run("npm", args);
  if (windows && !existsSync(join(bin, "initdb.exe"))) throw new Error("PostgreSQL download failed. Check your internet connection and retry.");
  writeFileSync(marker, hash);
}

function build() {
  const hash = createHash("sha256");
  for (const file of ["package-lock.json", "next.config.ts", "tsconfig.json", "postcss.config.mjs",
    ...readdirSync("src", { recursive: true, withFileTypes: true }).filter(f => f.isFile()).map(f => join(f.parentPath, f.name)).sort()]) {
    hash.update(file).update(readFileSync(file));
  }
  const marker = ".next/.agent-world";
  const digest = hash.digest("hex");
  if (cached(marker, digest) && existsSync(".next/BUILD_ID")) return;
  console.log("Building the office...");
  run(process.execPath, [next, "build"]);
  writeFileSync(marker, digest);
}

async function assertAvailable(number) {
  const server = createServer();
  await new Promise((ok, fail) => {
    server.once("error", () => fail(new Error(`Port ${number} is busy. Close the other instance first.`)));
    server.listen(number, host, () => server.close(ok));
  });
}

async function database() {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const password = secret("database.key");
  const dbUrl = `postgres://agentworld:${password}@${host}:${dbPort}/postgres`;
  if (!existsSync(join(data, "PG_VERSION"))) {
    pg("initdb", "-U", "agentworld", "-A", "scram-sha-256", "--pwfile", join(home, "database.key"), "--encoding=UTF8", "--locale=C");
  }
  const ctl = join(bin, windows ? "pg_ctl.exe" : "pg_ctl");
  // An abrupt console close may have left our own database running.
  if (spawnSync(ctl, ["-D", data, "status"], { stdio: "ignore" }).status !== 0) {
    await assertAvailable(dbPort);
    pg("pg_ctl", "-l", join(home, "postgres.log"), "-o", `-h ${host} -p ${dbPort}`, "-w", "start");
  }
  dbRunning = true;
  Object.assign(process.env, { DATABASE_URL: dbUrl, DATABASE_URL_UNPOOLED: dbUrl, SESSION_SECRET: secret("session.key") });
  const script = (file, ...args) => run(process.execPath, ["--import", "tsx", `scripts/${file}.ts`, ...args]);
  script("migrate");
  const { default: postgres } = await import("postgres");
  const sql = postgres(dbUrl, { max: 1 });
  try {
    if (!(await sql`select id from users limit 1`).length) {
      if (live) {
        console.log("Choose your local Agent World password for admin@agentworld.local.");
        delete process.env.ASCENT_NEW_PASSWORD;
        script("create-user", "admin@agentworld.local", "Administrator", "admin");
      } else script("seed", "--demo");
    }
  } finally {
    await sql.end();
  }
}

function start(args) {
  const child = spawn(process.execPath, args, { stdio: "inherit" });
  children.push(child);
  child.once("exit", () => {
    if (!stopping) {
      console.error(`Unexpected exit: ${args.at(-1)}`);
      process.exitCode = 1;
      stopping = true;
    }
  });
}

async function main() {
  await assertAvailable(port);
  Object.assign(process.env, {
    NEXT_DIST_DIR: ".next", NEXT_TELEMETRY_DISABLED: "1", AGENTS_FAKE_PROVIDER: live ? "0" : "1",
    OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", AGENTS_USE_CLAUDE_CLI: "0",
  });
  if (live) {
    console.log("Live mode uses your ChatGPT login for model calls. Run codex login before starting.");
    const vendor = "vendor/x86_64-pc-windows-msvc/codex/codex.exe";
    const root = join(process.env.APPDATA, "npm/node_modules/@openai/codex");
    const exe = [join(root, "node_modules/@openai/codex-win32-x64", vendor), join(root, vendor)].find(p => existsSync(p));
    if (exe && !process.env.AGENTS_CODEX_BIN) process.env.AGENTS_CODEX_BIN = exe;
    run(process.env.AGENTS_CODEX_BIN || "codex.exe", ["login", "status"], { timeout: 15000 });
  }
  install();
  build();
  await database();
  start([next, "start", "--hostname", host, "--port", String(port)]);
  start(["--import", "tsx", "scripts/research-worker.ts"]);
  for (let i = 0; !stopping; i++) {
    if (i > 90) throw new Error("Agent World did not start in time.");
    const health = await fetch(url + "/api/health", { signal: AbortSignal.timeout(4000) }).catch(() => null);
    if (health?.ok && (await health.json()).db === "up") break;
    await wait(1000);
  }
  if (stopping) return;
  console.log(`\n${url}/login\n`, live ? "admin@agentworld.local" : "Demo: admin@ascent.demo / ascent-demo-2027");
  if (check) {
    process.env.E2E_BASE_URL = url;
    run(process.execPath, ["node_modules/@playwright/test/cli.js", "test", "e2e/auth.spec.ts"]);
    const { default: postgres } = await import("postgres");
    const sql = postgres(process.env.DATABASE_URL);
    try {
      const [worker] = await sql`select status, mode from research_worker where id = 'local'`;
      if (worker?.status !== "ready" || worker.mode !== "offline-demo") throw new Error("Missing worker heartbeat");
    } finally {
      await sql.end();
    }
    return;
  }
  if (windows) spawn("explorer.exe", [url + "/login"], { stdio: "ignore" }).unref();
  console.log("Keep this window open. Press Ctrl+C to stop Agent World.");
  while (!stopping) await wait(500);
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => { stopping = true; });
try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  stopping = true;
  for (const child of children) if (child.exitCode === null) child.kill();
  for (let i = 0; i < 40 && children.some(c => c.exitCode === null && !c.signalCode); i++) await wait(100);
  if (dbRunning) pg("pg_ctl", "-m", "fast", "-w", "stop");
}
