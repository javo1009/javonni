import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { adoptedRepos, agentMemories, agentMessages, agents } from "@/db/schema";
import { createTestDb, type TestDb } from "@/test/db";
import { createDbStore } from "../store";

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t.drop());

describe("createDbStore", () => {
  it("ensureSuperAgent creates the root once and returns it again", async () => {
    const store = createDbStore(t.db);
    const a = await store.ensureSuperAgent();
    expect(a).toMatchObject({
      parentId: null,
      name: "Super Agent",
      depth: 0,
      level: 1,
      xp: 0,
      preferredProvider: "anthropic",
      status: "active",
    });
    expect(a.role).toMatch(/single point of contact/);
    const b = await store.ensureSuperAgent();
    expect(b.id).toBe(a.id);
    expect(await store.getAgent(a.id)).toEqual(a);
    expect(await store.getAgent("00000000-0000-4000-8000-000000000000")).toBeNull();
  });

  it("ensureSuperAgent is race-safe: concurrent callers share one root", async () => {
    const t2 = await createTestDb();
    try {
      const store = createDbStore(t2.db);
      const results = await Promise.all(Array.from({ length: 8 }, () => store.ensureSuperAgent()));
      expect(new Set(results.map((r) => r.id)).size).toBe(1);
      const roots = await t2.db.select().from(agents);
      expect(roots).toHaveLength(1);
    } finally {
      await t2.drop();
    }
  });

  it("the database refuses a second root", async () => {
    await expect(
      t.db.insert(agents).values({ name: "Another", role: "r", preferredProvider: "openai", depth: 0 }),
    ).rejects.toThrow();
  });

  it("creates children, lists only non-retired agents, and enforces unique sibling names", async () => {
    const store = createDbStore(t.db);
    const root = await store.ensureSuperAgent();
    const child = await store.createAgent({
      parentId: root.id,
      name: "Researcher",
      role: "Finds things",
      preferredProvider: "openai",
      depth: 1,
    });
    expect(child).toMatchObject({ parentId: root.id, name: "Researcher", depth: 1, level: 1, xp: 0 });

    await expect(
      store.createAgent({ parentId: root.id, name: "Researcher", role: "dup", preferredProvider: "openai", depth: 1 }),
    ).rejects.toThrow();

    // The same name under a different parent is fine.
    const grand = await store.createAgent({
      parentId: child.id,
      name: "Researcher",
      role: "nested",
      preferredProvider: "openai",
      depth: 2,
    });
    expect(grand.depth).toBe(2);

    const retired = await store.createAgent({
      parentId: root.id,
      name: "Old",
      role: "retired",
      preferredProvider: "anthropic",
      depth: 1,
    });
    await t.db.update(agents).set({ status: "retired" }).where(eq(agents.id, retired.id));
    const names = (await store.listAgents()).map((a) => a.name);
    expect(names).toContain("Researcher");
    expect(names).not.toContain("Old");
  });

  it("persists progress", async () => {
    const store = createDbStore(t.db);
    const root = await store.ensureSuperAgent();
    await store.setProgress(root.id, { xp: 120, level: 2 });
    expect(await store.getAgent(root.id)).toMatchObject({ xp: 120, level: 2 });
  });

  it("stores memories and lists them newest first with a limit", async () => {
    const store = createDbStore(t.db);
    const root = await store.ensureSuperAgent();
    for (const n of [1, 2, 3]) {
      await store.addMemory(root.id, { kind: "fact", content: `fact ${n}`, importance: n, source: "chat" });
      await new Promise((r) => setTimeout(r, 5));
    }
    const all = await store.listMemories(root.id);
    expect(all.map((m) => m.content)).toEqual(["fact 3", "fact 2", "fact 1"]);
    expect(all[0]).toMatchObject({ agentId: root.id, kind: "fact", importance: 3, source: "chat" });
    expect(all[0].createdAt).toBeInstanceOf(Date);
    expect(await store.listMemories(root.id, 2)).toHaveLength(2);
  });

  it("logs messages, including user (null) endpoints", async () => {
    const store = createDbStore(t.db);
    const root = await store.ensureSuperAgent();
    await store.logMessage({
      fromAgentId: null,
      toAgentId: root.id,
      content: "hi",
      provider: null,
      inputTokens: 0,
      outputTokens: 0,
    });
    await store.logMessage({
      fromAgentId: root.id,
      toAgentId: null,
      content: "hello",
      provider: "openai",
      inputTokens: 10,
      outputTokens: 5,
    });
    const rows = await t.db.select().from(agentMessages);
    expect(rows).toHaveLength(2);
    const reply = rows.find((r) => r.content === "hello");
    expect(reply).toMatchObject({ fromAgentId: root.id, toAgentId: null, provider: "openai", inputTokens: 10, outputTokens: 5 });
  });

  it("upserts, reads and clears provider cooldowns", async () => {
    const store = createDbStore(t.db);
    expect(await store.getProviderStates()).toEqual({});
    const first = new Date("2030-01-01T10:00:00Z");
    const second = new Date("2030-01-01T12:00:00Z");
    await store.markProviderExhausted("anthropic", first, "credit balance");
    await store.markProviderExhausted("anthropic", second, "spend cap");
    await store.markProviderExhausted("openai", first, "quota");
    const states = await store.getProviderStates();
    expect(Object.keys(states).sort()).toEqual(["anthropic", "openai"]);
    expect(states.anthropic).toEqual({ exhaustedUntil: second, reason: "spend cap" });
    await store.clearProviderState("anthropic");
    await store.clearProviderState("anthropic"); // already cleared: no-op
    expect(Object.keys(await store.getProviderStates())).toEqual(["openai"]);
  });

  it("records adopted repos idempotently", async () => {
    const store = createDbStore(t.db);
    const root = await store.ensureSuperAgent();
    expect(await store.hasAdoptedRepo("acme/widget")).toBe(false);
    const input = {
      fullName: "acme/widget",
      url: "https://github.com/acme/widget",
      stars: 100,
      summary: "first",
      adoptedByAgentId: root.id,
    };
    await store.recordAdoptedRepo(input);
    await store.recordAdoptedRepo({ ...input, stars: 999, summary: "second" });
    expect(await store.hasAdoptedRepo("acme/widget")).toBe(true);
    expect(await store.hasAdoptedRepo("ACME/Widget")).toBe(true);
    const rows = await t.db.select().from(adoptedRepos);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ stars: 100, summary: "first", adoptedByAgentId: root.id });
  });

  it("cascades deletes to children and memories; adopted repos keep their row", async () => {
    const t2 = await createTestDb();
    try {
      const store = createDbStore(t2.db);
      const root = await store.ensureSuperAgent();
      const mid = await store.createAgent({ parentId: root.id, name: "Mid", role: "m", preferredProvider: "openai", depth: 1 });
      const leaf = await store.createAgent({ parentId: mid.id, name: "Leaf", role: "l", preferredProvider: "openai", depth: 2 });
      await store.addMemory(leaf.id, { kind: "lesson", content: "x", importance: 3, source: "chat" });
      await store.logMessage({ fromAgentId: mid.id, toAgentId: leaf.id, content: "do it", provider: null, inputTokens: 0, outputTokens: 0 });
      await store.recordAdoptedRepo({ fullName: "a/b", url: "https://github.com/a/b", stars: 1, summary: "s", adoptedByAgentId: leaf.id });

      await t2.db.delete(agents).where(eq(agents.id, mid.id));

      expect(await store.getAgent(leaf.id)).toBeNull();
      expect(await t2.db.select().from(agentMemories)).toHaveLength(0);
      expect(await t2.db.select().from(agentMessages)).toHaveLength(0);
      const repos = await t2.db.select().from(adoptedRepos);
      expect(repos).toHaveLength(1);
      expect(repos[0].adoptedByAgentId).toBeNull();
    } finally {
      await t2.drop();
    }
  });
});
