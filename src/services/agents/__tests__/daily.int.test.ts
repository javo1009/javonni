import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentErrors, agentEvents, agents, agentTurns, dailyReviews, researchAssignments, sharedLessons } from "@/db/schema";
import { canSpawn } from "@/domain/agents/gamification";
import { DEFAULT_LIMITS } from "@/domain/agents/types";
import { createTestDb, type TestDb } from "@/test/db";
import { makeActor } from "@/test/seed";
import { reviewDaily, simulateResearchReview } from "../daily";
import { createDbStore } from "../store";

const midnight = new Date("2027-02-01T19:00:00.000Z"); // Feb 2, 00:00 in Tashkent
const before = new Date(midnight.getTime() - 1);
const lesson = { content: "Checking dates — verify the publication date.", question: "What must be verified?" };
let t: TestDb;
let rootId: string;
let lessonId: string;

beforeEach(async () => {
  t = await createTestDb();
  rootId = (await createDbStore(t.db).ensureSuperAgent()).id;
  const [shared] = await t.db.insert(sharedLessons).values(lesson).returning();
  lessonId = shared.id;
});
afterEach(() => t.drop());

function create(name: string, parentId = rootId) {
  return createDbStore(t.db).createAgent({
    name, parentId, role: "Research", preferredProvider: "openai", depth: parentId === rootId ? 1 : 2,
  });
}

async function complete(agentId: string, error: boolean, createdAt = before, assignmentId?: string) {
  const taskId = randomUUID();
  await t.db.insert(agentEvents).values({ kind: "completed", agentId, createdAt, taskId, assignmentId });
  if (error) await t.db.insert(agentErrors).values({ taskId, agentId, lessonId, kind: "protocol", createdAt });
}

describe("daily review", () => {
  it("only counts completed tasks inside the Tashkent day and exempts the root", async () => {
    const agent = await create("Analyst");
    await complete(rootId, true);
    await complete(agent.id, false);
    await t.db.insert(agentEvents).values({ kind: "interrupted", taskId: randomUUID(), agentId: agent.id, createdAt: before });
    await complete(agent.id, true, midnight);
    expect(await reviewDaily(t.db, midnight)).toMatchObject({
      status: "done", reviews: [{ day: "2027-02-01", retiredId: null, successorId: null }],
    });
    expect(await reviewDaily(t.db, new Date("2027-02-02T19:00Z"))).toMatchObject({
      reviews: [{ day: "2027-02-02", retiredId: agent.id, errors: 1, tasks: 1 }],
    });
  });

  it("prioritizes error count, retains the archive and transfers children and shared lessons only", async () => {
    const store = createDbStore(t.db);
    const old = await create("Research Scout");
    const peer = await create("Analyst");
    await store.setProgress(old.id, { level: 3, xp: 300 });
    const children = [await create("One", old.id), await create("Two", old.id)];
    await store.addMemory(old.id, { kind: "episode", content: "Private history", importance: 3, source: "chat" });
    await complete(peer.id, true);
    await complete(old.id, true);
    await complete(old.id, true);
    await complete(old.id, false);
    const results = await Promise.all([reviewDaily(t.db, midnight), reviewDaily(t.db, midnight)]);
    expect(results.filter((r) => r.status === "done" && !r.reviews.length)).toHaveLength(1);
    const reviews = await t.db.select().from(dailyReviews);
    expect(reviews).toMatchObject([{ retiredId: old.id, errors: 2, tasks: 3 }]);
    const successorId = reviews[0].successorId!;
    expect(successorId).not.toBe(old.id);
    expect(await store.getAgent(old.id)).toMatchObject({ status: "retired", xp: 300 });
    expect(await store.listMemories(old.id)).toEqual(expect.arrayContaining([expect.objectContaining({ content: "Private history" })]));
    const all = await store.listAgents();
    expect(all).toHaveLength(5);
    const next = all.find((a) => a.id === successorId)!;
    expect(next).toEqual({ ...old, id: successorId });
    for (const child of children) expect(await store.getAgent(child.id)).toMatchObject({ parentId: successorId });
    expect(canSpawn(next, all, DEFAULT_LIMITS).ok).toBe(false);
    expect(await store.listMemories(successorId)).toMatchObject([{ kind: "lesson", content: lesson.content }]);
    const events = await t.db.select().from(agentEvents).where(eq(agentEvents.kind, "retired"));
    expect(events).toMatchObject([{ agentId: old.id, targetId: successorId }]);
  });

  it("breaks ties by error rate then UUID", async () => {
    const a = await create("A");
    const b = await create("B");
    const c = await create("C");
    await complete(a.id, true);
    await complete(a.id, false);
    await complete(b.id, true);
    await complete(c.id, true);
    expect(await reviewDaily(t.db, midnight)).toMatchObject({
      reviews: [{ retiredId: [b.id, c.id].sort()[0], errors: 1, tasks: 1 }],
    });
  });

  it("catches up in order including empty days and previews without writing or retiring anyone twice", async () => {
    const a = await create("A");
    const b = await create("B");
    await complete(a.id, true);
    await complete(a.id, true, midnight);
    await complete(a.id, true, midnight);
    await complete(b.id, true, midnight);
    const later = new Date("2027-02-03T19:00Z");
    const expected = {
      status: "done", reviews: [
        { day: "2027-02-01", retiredId: a.id },
        { day: "2027-02-02", retiredId: b.id },
        { day: "2027-02-03", retiredId: null },
      ],
    };
    expect(await reviewDaily(t.db, later, true)).toMatchObject(expected);
    expect(await t.db.select().from(dailyReviews)).toHaveLength(0);
    expect(await t.db.select().from(agents)).toHaveLength(3);
    expect(await reviewDaily(t.db, later)).toMatchObject(expected);
    expect(await reviewDaily(t.db, later)).toEqual({ status: "done", reviews: [] });
  });

  it("defers while a turn is active, then proceeds after its lease expires", async () => {
    const agent = await create("Analyst");
    await complete(agent.id, true);
    const expiresAt = new Date(midnight.getTime() + 5000);
    await t.db.insert(agentTurns).values({ expiresAt });
    expect(await reviewDaily(t.db, midnight)).toEqual({ status: "busy" });
    expect(await t.db.select().from(dailyReviews)).toHaveLength(0);
    expect(await reviewDaily(t.db, expiresAt)).toMatchObject({ reviews: [{ retiredId: agent.id }] });
  });
});

it("simulates research separately across the Tashkent boundary without retiring the pilot team", async () => {
  const admin = await makeActor(t.db, "research@world.test", "admin");
  const [{ id }] = await t.db.insert(researchAssignments).values({
    createdBy: admin.id, title: "Research", instructions: "Check dates",
  }).returning();
  const analyst = await create("Analyst");
  const scout = await create("Scout");
  await complete(scout.id, true);
  await complete(analyst.id, false);
  await complete(rootId, true, before, id);
  await t.db.insert(agentEvents).values({
    kind: "interrupted", agentId: analyst.id, taskId: randomUUID(), assignmentId: id, createdAt: before,
  });
  expect(await simulateResearchReview(t.db, before)).toEqual({ day: "2027-02-01", candidate: null });

  await complete(analyst.id, true, before, id);
  await complete(analyst.id, true, before, id);
  await complete(analyst.id, false, before, id);
  expect(await simulateResearchReview(t.db, before)).toEqual({
    day: "2027-02-01", candidate: { id: analyst.id, name: analyst.name, errors: 2, tasks: 3 },
  });
  expect(await simulateResearchReview(t.db, midnight)).toEqual({ day: "2027-02-02", candidate: null });
  expect(await t.db.select().from(dailyReviews)).toHaveLength(0);
  expect(await reviewDaily(t.db, midnight)).toMatchObject({ reviews: [{ retiredId: scout.id, errors: 1, tasks: 1 }] });
  expect(await createDbStore(t.db).getAgent(analyst.id)).toMatchObject({ status: "active" });
});
