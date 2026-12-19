import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEST_TEMPLATE_URL, withDatabase } from "@/test/urls";

/**
 * Migration 0004 (remove_deepseek) tested against a REAL upgrade path:
 *  1. a brand-new empty database is migrated with a copy of ./drizzle that stops at 0003
 *     (journal truncated), exactly the state of an install that already ran the agents migration;
 *  2. rows that use 'deepseek' are inserted;
 *  3. the real ./drizzle folder is applied, so drizzle runs 0004 and subsequent migrations (same code path as db:migrate).
 */

const REAL_FOLDER = path.resolve(process.cwd(), "drizzle");
const dbName = `t_mig4_${randomBytes(5).toString("hex")}`;
const adminUrl = withDatabase(TEST_TEMPLATE_URL, "postgres");
const dbUrl = withDatabase(TEST_TEMPLATE_URL, dbName);
const opts = { max: 1, prepare: false, onnotice: () => {} } as const;

let tmpFolder: string;
let sql: postgres.Sql;

const ids = {
  root: "11111111-1111-4111-8111-111111111111",
  onDeepseek: "22222222-2222-4222-8222-222222222222",
  onOpenai: "33333333-3333-4333-8333-333333333333",
};

/** A copy of ./drizzle that only contains migrations up to and including 0003. */
function copyUpTo0003(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mig0003-"));
  fs.mkdirSync(path.join(dir, "meta"));
  const journal = JSON.parse(fs.readFileSync(path.join(REAL_FOLDER, "meta", "_journal.json"), "utf8")) as {
    entries: { idx: number; tag: string }[];
  };
  journal.entries = journal.entries.filter((e) => e.idx <= 3);
  expect(journal.entries.at(-1)?.tag).toBe("0003_agents");
  fs.writeFileSync(path.join(dir, "meta", "_journal.json"), JSON.stringify(journal));
  for (const e of journal.entries) fs.copyFileSync(path.join(REAL_FOLDER, `${e.tag}.sql`), path.join(dir, `${e.tag}.sql`));
  return dir;
}

const enumLabels = async () =>
  (await sql`select e.enumlabel from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = 'agent_provider' order by e.enumsortorder`).map(
    (r) => r.enumlabel as string,
  );

beforeAll(async () => {
  const admin = postgres(adminUrl, opts);
  try {
    await admin.unsafe(`create database "${dbName}"`);
  } finally {
    await admin.end({ timeout: 5 });
  }
  sql = postgres(dbUrl, opts);

  // 1. State at migration 0003.
  tmpFolder = copyUpTo0003();
  await migrate(drizzle(sql), { migrationsFolder: tmpFolder });
  expect(await enumLabels()).toEqual(["anthropic", "openai", "deepseek"]);

  // 2. Data written while DeepSeek still existed.
  await sql`insert into agents (id, parent_id, name, role, preferred_provider, depth) values
    (${ids.root}, null, 'Super Agent', 'root', 'anthropic', 0),
    (${ids.onDeepseek}, ${ids.root}, 'Cheap Scout', 'uses deepseek', 'deepseek', 1),
    (${ids.onOpenai}, ${ids.root}, 'Reader', 'uses openai', 'openai', 1)`;
  await sql`insert into agent_messages (from_agent_id, to_agent_id, content, provider) values
    (${ids.root}, ${ids.onDeepseek}, 'answered by deepseek', 'deepseek'),
    (${ids.root}, ${ids.onOpenai}, 'answered by openai', 'openai'),
    (${ids.root}, ${ids.onOpenai}, 'no provider', null)`;
  await sql`insert into agent_provider_state (provider, exhausted_until, reason) values
    ('deepseek', now() + interval '1 hour', 'Insufficient Balance'),
    ('anthropic', now() + interval '2 hours', 'spend cap')`;

  // 3. Apply the real folder: 0004 and later migrations are pending.
  await migrate(drizzle(sql), { migrationsFolder: REAL_FOLDER });
});

afterAll(async () => {
  await sql?.end({ timeout: 5 });
  if (tmpFolder) fs.rmSync(tmpFolder, { recursive: true, force: true });
  const admin = postgres(adminUrl, opts);
  try {
    await admin.unsafe(`drop database if exists "${dbName}" with (force)`);
  } finally {
    await admin.end({ timeout: 5 });
  }
});

describe("migration 0004_remove_deepseek", () => {
  it("is applied immediately after 0003 and all later migrations are recorded", async () => {
    const journal = JSON.parse(fs.readFileSync(path.join(REAL_FOLDER, "meta", "_journal.json"), "utf8")) as {
      entries: { tag: string; when: number }[];
    };
    expect(journal.entries[4]?.tag).toBe("0004_remove_deepseek");
    const applied = await sql`select created_at from drizzle.__drizzle_migrations order by id`;
    expect(applied.map((row) => Number(row.created_at))).toEqual(journal.entries.map((entry) => entry.when));
  });

  it("moves agents that preferred deepseek to openai and leaves the others alone", async () => {
    const rows = await sql`select id, name, preferred_provider from agents order by name`;
    expect(Object.fromEntries(rows.map((r) => [r.name, r.preferred_provider]))).toEqual({
      "Cheap Scout": "openai",
      Reader: "openai",
      "Super Agent": "anthropic",
    });
    expect(rows).toHaveLength(3);
  });

  it("nulls the provider on deepseek messages but keeps every message", async () => {
    const rows = await sql`select content, provider from agent_messages order by content`;
    expect(rows).toEqual([
      { content: "answered by deepseek", provider: null },
      { content: "answered by openai", provider: "openai" },
      { content: "no provider", provider: null },
    ]);
  });

  it("deletes the deepseek cooldown row and keeps the others", async () => {
    const rows = await sql`select provider, reason from agent_provider_state`;
    expect(rows).toEqual([{ provider: "anthropic", reason: "spend cap" }]);
  });

  it("recreates the enum without deepseek (single type, correct order) and no rejected writes sneak in", async () => {
    expect(await enumLabels()).toEqual(["anthropic", "openai"]);
    const types = await sql`select count(*)::int as n from pg_type where typname = 'agent_provider'`;
    expect(types[0].n).toBe(1);
    const cols = await sql`select table_name, column_name, udt_name from information_schema.columns
      where column_name in ('provider', 'preferred_provider') and table_name like 'agent%' order by table_name`;
    expect(cols.map((c) => c.udt_name)).toEqual(["agent_provider", "agent_provider", "agent_provider"]);

    await expect(sql`insert into agent_provider_state (provider, exhausted_until) values ('deepseek', now())`).rejects.toThrow(
      /invalid input value for enum agent_provider/,
    );
    await expect(
      sql`insert into agents (parent_id, name, role, preferred_provider, depth) values (${ids.root}, 'X', 'x', 'deepseek', 1)`,
    ).rejects.toThrow(/invalid input value for enum agent_provider/);
    await expect(sql`insert into agent_messages (content, provider) values ('x', 'deepseek')`).rejects.toThrow(
      /invalid input value for enum agent_provider/,
    );
  });

  it("keeps the provider_state primary key and still accepts valid providers", async () => {
    await sql`insert into agent_provider_state (provider, exhausted_until) values ('openai', now())`;
    await expect(sql`insert into agent_provider_state (provider, exhausted_until) values ('openai', now())`).rejects.toThrow(
      /duplicate key/,
    );
  });

  it("is a no-op to re-run migrate (already applied)", async () => {
    await migrate(drizzle(sql), { migrationsFolder: REAL_FOLDER });
    expect(await enumLabels()).toEqual(["anthropic", "openai"]);
  });
});
