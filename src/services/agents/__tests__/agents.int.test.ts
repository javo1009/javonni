import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { agentMemories, agentMessages, agents, auditLog } from "@/db/schema";
import { ProviderHttpError } from "@/domain/agents/types";
import { createTestDb, type TestDb } from "@/test/db";
import { makeActor } from "@/test/seed";
import { ForbiddenError, NotFoundError, ValidationError, type Actor } from "../../types";
import { createRuntimeDeps, chat, getAgentMemories, getOverview } from "../index";
import { createFakeProvider } from "../fake";
import { createRouter } from "../router";
import { createDbStore } from "../store";
import type { RuntimeDeps } from "../runtime";

let t: TestDb;
let admin: Actor;
let teacher: Actor;
let student: Actor;

const FAKE_ENV = { AGENTS_FAKE_PROVIDER: "1" };

beforeAll(async () => {
  t = await createTestDb();
  admin = await makeActor(t.db, "admin@x.test", "admin");
  teacher = await makeActor(t.db, "teacher@x.test", "teacher");
  student = await makeActor(t.db, "student@x.test", "student");
});
afterAll(() => t.drop());

describe("authorization", () => {
  it("rejects non-admins everywhere and leaves no trace", async () => {
    const deps = createRuntimeDeps(t.db, FAKE_ENV);
    for (const who of [teacher, student]) {
      await expect(chat(t.db, who, "hello", deps)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(getOverview(t.db, who, { env: FAKE_ENV })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(getAgentMemories(t.db, who, "00000000-0000-4000-8000-000000000000")).rejects.toBeInstanceOf(
        ForbiddenError,
      );
    }
    expect(await t.db.select().from(agents)).toHaveLength(0);
    expect(await t.db.select().from(auditLog).where(eq(auditLog.action, "agents.chat"))).toHaveLength(0);
  });
});

describe("chat", () => {
  it("validates the message", async () => {
    const deps = createRuntimeDeps(t.db, FAKE_ENV);
    await expect(chat(t.db, admin, "   ", deps)).rejects.toBeInstanceOf(ValidationError);
    await expect(chat(t.db, admin, "x".repeat(4001), deps)).rejects.toBeInstanceOf(ValidationError);
  });

  it("runs a full turn with the fake provider and persists agent, memory, messages and xp", async () => {
    const deps = createRuntimeDeps(t.db, FAKE_ENV);
    const secret = "tell me a secret plan unique-marker-7";
    const result = await chat(t.db, admin, `  ${secret}  `, deps);
    expect(result.reply).toContain("unique-marker-7");
    expect(result.partial).toBe(false);
    expect(result.trace.length).toBeGreaterThan(0);

    const [root] = await t.db.select().from(agents).where(eq(agents.name, "Super Agent"));
    expect(root).toBeTruthy();
    expect(root.xp).toBeGreaterThan(0);

    const mems = await t.db.select().from(agentMemories).where(eq(agentMemories.agentId, root.id));
    expect(mems.length).toBeGreaterThan(0);

    const msgs = await t.db.select().from(agentMessages);
    expect(msgs.some((m) => m.fromAgentId === null && m.toAgentId === root.id && m.content === secret)).toBe(true);
    expect(msgs.some((m) => m.fromAgentId === root.id && m.toAgentId === null)).toBe(true);

    // Audit: who and how long, never what.
    const audits = await t.db.select().from(auditLog).where(eq(auditLog.action, "agents.chat"));
    expect(audits.length).toBeGreaterThan(0);
    const last = audits[audits.length - 1];
    expect(last).toMatchObject({ actorId: admin.id, entity: "agent", meta: { chars: secret.length } });
    expect(JSON.stringify(audits)).not.toContain("unique-marker-7");
  });
});

describe("getOverview", () => {
  it("returns agents, all three providers, messages and adopted repos", async () => {
    const store = createDbStore(t.db);
    const root = await store.ensureSuperAgent();
    await store.recordAdoptedRepo({
      fullName: "acme/widget",
      url: "https://github.com/acme/widget",
      stars: 42,
      summary: "A widget.",
      adoptedByAgentId: root.id,
    });
    const o = await getOverview(t.db, admin, { env: FAKE_ENV });

    const view = o.agents.find((a) => a.id === root.id)!;
    expect(view).toMatchObject({
      name: "Super Agent",
      depth: 0,
      children: 0,
      slots: 3, // base 1 + floor(1/2) + 2 for the root
    });
    expect(view.memoryCount).toBeGreaterThan(0);
    expect(view.xpIntoLevel).toBeGreaterThanOrEqual(0);
    expect(view.xpForNextLevel).toBeGreaterThan(0);

    expect(o.providers.map((p) => p.id)).toEqual(["anthropic", "openai", "deepseek"]);
    expect(o.providers.every((p) => p.configured && p.exhaustedUntil === null && p.reason === null)).toBe(true);

    expect(o.recentMessages.length).toBeGreaterThan(0);
    const user = o.recentMessages.find((m) => m.fromName === null && m.toName === "Super Agent");
    expect(user).toBeTruthy();
    const times = o.recentMessages.map((m) => m.createdAt);
    expect([...times].sort().reverse()).toEqual(times);

    expect(o.adopted[0]).toMatchObject({ fullName: "acme/widget", stars: 42, summary: "A widget." });
    expect(typeof o.adopted[0].adoptedAt).toBe("string");
  });

  it("creates the Super Agent when missing", async () => {
    const t2 = await createTestDb();
    try {
      const a2 = await makeActor(t2.db, "admin@y.test", "admin");
      const o = await getOverview(t2.db, a2, { env: {} });
      expect(o.agents).toHaveLength(1);
      expect(o.providers.every((p) => !p.configured)).toBe(true);
      expect(o.recentMessages).toEqual([]);
      expect(o.adopted).toEqual([]);
    } finally {
      await t2.drop();
    }
  });

  it("only reports a cooldown while it is still in the future", async () => {
    const store = createDbStore(t.db);
    await store.markProviderExhausted("deepseek", new Date(Date.now() - 60_000), "old");
    await store.markProviderExhausted("openai", new Date(Date.now() + 3_600_000), "quota");
    const o = await getOverview(t.db, admin, { env: FAKE_ENV });
    expect(o.providers.find((p) => p.id === "deepseek")!.exhaustedUntil).toBeNull();
    const openai = o.providers.find((p) => p.id === "openai")!;
    expect(openai.exhaustedUntil).not.toBeNull();
    expect(openai.reason).toBe("quota");
    await store.clearProviderState("deepseek");
    await store.clearProviderState("openai");
  });
});

describe("getAgentMemories", () => {
  it("returns newest-first memory views and 404s for unknown agents", async () => {
    const store = createDbStore(t.db);
    const root = await store.ensureSuperAgent();
    await store.addMemory(root.id, { kind: "lesson", content: "newest lesson", importance: 5, source: "test" });
    const mems = await getAgentMemories(t.db, admin, root.id);
    expect(mems[0]).toMatchObject({ kind: "lesson", content: "newest lesson", importance: 5, source: "test" });
    expect(typeof mems[0].createdAt).toBe("string");
    expect(await getAgentMemories(t.db, admin, root.id, 1)).toHaveLength(1);
    await expect(
      getAgentMemories(t.db, admin, "00000000-0000-4000-8000-000000000000"),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(getAgentMemories(t.db, admin, "not-a-uuid")).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("createRuntimeDeps", () => {
  it("honours AGENTS_MAX_TOTAL and ignores junk", () => {
    expect(createRuntimeDeps(t.db, { ...FAKE_ENV, AGENTS_MAX_TOTAL: "7" }).limits?.maxTotalAgents).toBe(7);
    expect(createRuntimeDeps(t.db, { ...FAKE_ENV, AGENTS_MAX_TOTAL: "lots" }).limits?.maxTotalAgents).toBeUndefined();
    expect(createRuntimeDeps(t.db, FAKE_ENV).limits?.maxTotalAgents).toBeUndefined();
  });
});

describe("failover end-to-end", () => {
  it("serves from openai when anthropic is out of credit, and records the cooldown", async () => {
    const store = createDbStore(t.db);
    const anthropic = createFakeProvider("anthropic", {
      failWith: new ProviderHttpError({
        provider: "anthropic",
        status: 400,
        body: '{"error":{"message":"Your credit balance is too low to access the Anthropic API."}}',
      }),
    });
    const openai = createFakeProvider("openai");
    const deepseek = createFakeProvider("deepseek");
    const deps: RuntimeDeps = {
      store,
      router: createRouter({ providers: [anthropic, openai, deepseek], store }),
    };

    const result = await chat(t.db, admin, "please survive a failover", deps);
    expect(result.reply).toContain("failover");
    expect(result.failovers).toContainEqual({ from: "anthropic", to: "openai" });

    const o = await getOverview(t.db, admin, { env: FAKE_ENV });
    const a = o.providers.find((p) => p.id === "anthropic")!;
    expect(a.exhaustedUntil).not.toBeNull();
    expect(new Date(a.exhaustedUntil!).getTime()).toBeGreaterThan(Date.now());
    expect(o.providers.find((p) => p.id === "openai")!.exhaustedUntil).toBeNull();

    // The answering message is attributed to the provider that served it.
    const served = o.recentMessages.find((m) => m.fromName === "Super Agent" && m.toName === null);
    expect(served?.provider).toBe("openai");
  });
});
