import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { agentMemories, auditLog } from "@/db/schema";
import { ProviderHttpError, type ProviderId } from "@/domain/agents/types";
import { createTestDb, type TestDb } from "@/test/db";
import { makeActor } from "@/test/seed";
import { ForbiddenError, type Actor, type Db } from "../../types";
import { compactMemories } from "../compaction";
import { createFakeProvider } from "../fake";
import { createRuntimeDeps, getAgentMemories } from "../index";
import { createRouter } from "../router";
import type { RuntimeDeps } from "../runtime";
import { createDbStore } from "../store";

let t: TestDb;
let admin: Actor;
let teacher: Actor;
let student: Actor;

const BASE_TIME = new Date("2026-06-01T00:00:00Z");

type TxRunner = (target: Db, run: (tx: unknown) => Promise<unknown>, config?: unknown) => Promise<unknown>;

const bindMethods = <T extends object>(target: T, overrides: Record<string, unknown> = {}): T =>
  new Proxy(target, {
    get(obj, prop) {
      if (typeof prop === "string" && prop in overrides) return overrides[prop];
      const value = Reflect.get(obj, prop, obj);
      return typeof value === "function" ? value.bind(obj) : value;
    },
  });

/** A db whose transactions go through `runTx`, so tests can inject failures without production hooks. */
function dbWithTransaction(db: Db, runTx: TxRunner): Db {
  return bindMethods(db, {
    transaction: (run: (tx: unknown) => Promise<unknown>, config?: unknown) => runTx(db, run, config),
  });
}

/** The transaction handle throws when summaries are inserted, after the deletes already ran. */
const failOnMemoryInsert: TxRunner = (target, run, config) =>
  (target.transaction as unknown as (r: (tx: object) => Promise<unknown>, c?: unknown) => Promise<unknown>)(
    (tx) =>
      run(
        bindMethods(tx, {
          insert: (table: unknown) => {
            if (table === agentMemories) throw new Error("simulated crash before insert");
            return (tx as unknown as { insert: (t: unknown) => unknown }).insert(table);
          },
        }),
      ),
    config,
  );

async function seedMemories(
  agentId: string,
  items: {
    kind: "fact" | "episode" | "lesson";
    content: string;
    importance: number;
    dayOffset: number;
  }[],
) {
  await t.db.insert(agentMemories).values(
    items.map((item) => ({
      agentId,
      kind: item.kind,
      content: item.content,
      importance: item.importance,
      source: "chat",
      createdAt: new Date(BASE_TIME.getTime() + item.dayOffset * 86_400_000),
    })),
  );
}

beforeAll(async () => {
  t = await createTestDb();
  admin = await makeActor(t.db, "compact-admin@x.test", "admin");
  teacher = await makeActor(t.db, "compact-teacher@x.test", "teacher");
  student = await makeActor(t.db, "compact-student@x.test", "student");
});

afterAll(() => t.drop());

describe("compactMemories", () => {
  it("rejects non-admins", async () => {
    const deps = createRuntimeDeps(t.db, { AGENTS_FAKE_PROVIDER: "1" });
    for (const who of [teacher, student]) {
      await expect(compactMemories(t.db, who, { deps })).rejects.toBeInstanceOf(ForbiddenError);
    }
  });

  it("supports dry-run with zero LLM calls and zero DB writes", async () => {
    const t2 = await createTestDb();
    try {
      const a = await makeActor(t2.db, "dry@x.test", "admin");
      const store = createDbStore(t2.db);
      const root = await store.ensureSuperAgent();
      await t2.db.insert(agentMemories).values(
        Array.from({ length: 8 }, (_, i) => ({
          agentId: root.id,
          kind: "episode" as const,
          content: `episode ${i}`,
          importance: 2,
          source: "chat",
          createdAt: new Date(BASE_TIME.getTime() + i * 86_400_000),
        })),
      );
      const fake = createFakeProvider("anthropic");
      const deps: RuntimeDeps = { store, router: createRouter({ providers: [fake], store }) };

      const report = await compactMemories(t2.db, a, {
        deps,
        dryRun: true,
        policy: { memoryThreshold: 5, keepEpisodes: 2, maxImportance: 3 },
      });

      expect(fake.calls).toBe(0);
      expect(report.dryRun).toBe(true);
      expect(report.totalCompactedFrom).toBe(6);
      expect(report.totalCreated).toBe(0);
      expect(report.agents[0]).toMatchObject({ status: "dry-run", compactedFrom: 6 });
      expect(await t2.db.select().from(agentMemories)).toHaveLength(8);
    } finally {
      await t2.drop();
    }
  });

  it("compacts old low-importance episodes, keeps high-importance/facts/lessons/newest, and writes audit trail", async () => {
    const store = createDbStore(t.db);
    const root = await store.ensureSuperAgent();
    await seedMemories(root.id, [
      { kind: "fact", content: "CRITICAL_FACT", importance: 2, dayOffset: 1 },
      { kind: "lesson", content: "CRITICAL_LESSON", importance: 2, dayOffset: 2 },
      { kind: "episode", content: "OLD_HIGH_IMP_EPISODE", importance: 4, dayOffset: 3 },
      { kind: "episode", content: "OLD_CRITICAL_EPISODE", importance: 5, dayOffset: 4 },
      { kind: "episode", content: "LOW_EP_1", importance: 1, dayOffset: 5 },
      { kind: "episode", content: "LOW_EP_2", importance: 2, dayOffset: 6 },
      { kind: "episode", content: "LOW_EP_3", importance: 3, dayOffset: 7 },
      { kind: "episode", content: "LOW_EP_4", importance: 2, dayOffset: 8 },
      { kind: "episode", content: "NEWEST_EP_1", importance: 1, dayOffset: 9 },
      { kind: "episode", content: "NEWEST_EP_2", importance: 1, dayOffset: 10 },
    ]);

    const fake = createFakeProvider("anthropic", {
      script: () =>
        JSON.stringify({
          memories: [{ kind: "lesson", content: "Merged summary of 4 episodes", importance: 3 }],
        }),
    });
    const deps: RuntimeDeps = { store, router: createRouter({ providers: [fake], store }) };

    const report = await compactMemories(t.db, admin, {
      deps,
      policy: { memoryThreshold: 5, keepEpisodes: 2, maxImportance: 3, minCandidates: 2 },
    });

    expect(fake.calls).toBe(1);
    expect(report.totalCompactedFrom).toBe(4);
    expect(report.totalCreated).toBe(1);
    expect(report.agents[0]).toMatchObject({
      agentId: root.id,
      status: "compacted",
      compactedFrom: 4,
      createdCount: 1,
      provider: "anthropic",
    });

    const remaining = await t.db
      .select()
      .from(agentMemories)
      .where(eq(agentMemories.agentId, root.id));
    const contents = remaining.map((m) => m.content);
    expect(contents).toContain("CRITICAL_FACT");
    expect(contents).toContain("CRITICAL_LESSON");
    expect(contents).toContain("OLD_HIGH_IMP_EPISODE");
    expect(contents).toContain("OLD_CRITICAL_EPISODE");
    expect(contents).toContain("NEWEST_EP_1");
    expect(contents).toContain("NEWEST_EP_2");
    expect(contents).not.toContain("LOW_EP_1");
    expect(contents).not.toContain("LOW_EP_2");
    expect(contents).not.toContain("LOW_EP_3");
    expect(contents).not.toContain("LOW_EP_4");

    const summary = remaining.find((m) => m.source === "compaction");
    expect(summary).toMatchObject({
      kind: "lesson",
      content: "Merged summary of 4 episodes",
      importance: 3,
      compactedFrom: 4,
    });

    const memViews = await getAgentMemories(t.db, admin, root.id);
    expect(memViews.find((m) => m.source === "compaction")?.compactedFrom).toBe(4);

    const audits = await t.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, "agents.compact"), eq(auditLog.entityId, root.id)));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actorId: admin.id,
      entity: "agent",
      entityId: root.id,
      meta: { compactedFrom: 4, summaryCount: 1, provider: "anthropic" },
    });
  });

  it("leaves memories untouched when all LLM providers fail", async () => {
    const t2 = await createTestDb();
    try {
      const a = await makeActor(t2.db, "fail@x.test", "admin");
      const store = createDbStore(t2.db);
      const root = await store.ensureSuperAgent();
      await t2.db.insert(agentMemories).values(
        Array.from({ length: 7 }, (_, i) => ({
          agentId: root.id,
          kind: "episode" as const,
          content: `keep-on-fail-${i}`,
          importance: 2,
          source: "chat",
          createdAt: new Date(BASE_TIME.getTime() + i * 86_400_000),
        })),
      );

      const providers = (["anthropic", "openai"] as ProviderId[]).map((id) =>
        createFakeProvider(id, {
          failWith: new ProviderHttpError({ provider: id, status: 503, body: "down" }),
        }),
      );
      const deps: RuntimeDeps = { store, router: createRouter({ providers, store }) };

      const report = await compactMemories(t2.db, a, {
        deps,
        policy: { memoryThreshold: 4, keepEpisodes: 2, maxImportance: 3 },
      });

      expect(report.totalCompactedFrom).toBe(0);
      expect(report.totalCreated).toBe(0);
      expect(report.agents[0]?.status).toBe("failed");
      const rows = await t2.db.select().from(agentMemories);
      expect(rows).toHaveLength(7);
      expect(rows.some((r) => r.source === "compaction")).toBe(false);
      expect(await t2.db.select().from(auditLog).where(eq(auditLog.action, "agents.compact"))).toHaveLength(0);
    } finally {
      await t2.drop();
    }
  });

  it("rolls back deletion atomically if inserting summaries fails mid-transaction", async () => {
    const t2 = await createTestDb();
    try {
      const a = await makeActor(t2.db, "tx@x.test", "admin");
      const store = createDbStore(t2.db);
      const root = await store.ensureSuperAgent();
      await t2.db.insert(agentMemories).values(
        Array.from({ length: 7 }, (_, i) => ({
          agentId: root.id,
          kind: "episode" as const,
          content: `atomic-ep-${i}`,
          importance: 2,
          source: "chat",
          createdAt: new Date(BASE_TIME.getTime() + i * 86_400_000),
        })),
      );

      const fake = createFakeProvider("anthropic", {
        script: () =>
          JSON.stringify({ memories: [{ kind: "episode", content: "Summary", importance: 3 }] }),
      });
      const deps: RuntimeDeps = { store, router: createRouter({ providers: [fake], store }) };

      await expect(
        compactMemories(dbWithTransaction(t2.db, failOnMemoryInsert), a, {
          deps,
          policy: { memoryThreshold: 4, keepEpisodes: 2, maxImportance: 3 },
        }),
      ).rejects.toThrow("simulated crash before insert");

      const rows = await t2.db.select().from(agentMemories);
      expect(rows).toHaveLength(7);
      expect(rows.every((r) => r.content.startsWith("atomic-ep-"))).toBe(true);
      expect(await t2.db.select().from(auditLog).where(eq(auditLog.action, "agents.compact"))).toHaveLength(0);
    } finally {
      await t2.drop();
    }
  });

  it("marks only that agent as failed when its candidates change before the delete", async () => {
    const t2 = await createTestDb();
    try {
      const a = await makeActor(t2.db, "race@x.test", "admin");
      const store = createDbStore(t2.db);
      const root = await store.ensureSuperAgent();
      await t2.db.insert(agentMemories).values(
        Array.from({ length: 7 }, (_, i) => ({
          agentId: root.id,
          kind: "episode" as const,
          content: `race-ep-${i}`,
          importance: 2,
          source: "chat",
          createdAt: new Date(BASE_TIME.getTime() + i * 86_400_000),
        })),
      );
      const fake = createFakeProvider("anthropic", {
        script: () =>
          JSON.stringify({ memories: [{ kind: "episode", content: "Summary", importance: 3 }] }),
      });
      const deps: RuntimeDeps = { store, router: createRouter({ providers: [fake], store }) };

      // Another process removes one candidate between planning and the transaction.
      const racing = dbWithTransaction(t2.db, async (target, run, config) => {
        await target.delete(agentMemories).where(eq(agentMemories.content, "race-ep-0"));
        return (target.transaction as unknown as (r: (tx: unknown) => Promise<unknown>, c?: unknown) => Promise<unknown>)(
          run,
          config,
        );
      });

      const report = await compactMemories(racing, a, {
        deps,
        policy: { memoryThreshold: 4, keepEpisodes: 2, maxImportance: 3 },
      });

      expect(report.agents[0]?.status).toBe("failed");
      expect(report.agents[0]?.reason).toBe("candidate-set-changed");
      expect(report.totalCompactedFrom).toBe(0);
      const rows = await t2.db.select().from(agentMemories);
      expect(rows).toHaveLength(6);
      expect(rows.some((r) => r.source === "compaction")).toBe(false);
      expect(await t2.db.select().from(auditLog).where(eq(auditLog.action, "agents.compact"))).toHaveLength(0);
    } finally {
      await t2.drop();
    }
  });
});
