import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, it } from "vitest";
import { academyAttempts, agentErrors, agentEvents, agentMessages, agentTurns, assignmentAttempts, researchAssignments, sharedLessons } from "@/db/schema";
import { createTestDb, type TestDb } from "@/test/db";
import { makeActor } from "@/test/seed";
import { ForbiddenError, ValidationError, type Actor } from "@/services/types";
import { chat, createRuntimeDeps, getOverview } from "../index";
import { createDbStore } from "../store";
import { approveCorrection, getWorld } from "../world";
import { createWorldRecorder } from "../world-store";

let t: TestDb;
let admin: Actor;
beforeEach(async () => {
  t = await createTestDb();
  admin = await makeActor(t.db, "admin@world.test", "admin");
});
afterEach(() => t.drop());

const lesson = {
  situation: "Comparing publication dates",
  correction: "Check the date before citing a source.",
  approved: true,
};

async function answer() {
  await chat(t.db, admin, "private task", createRuntimeDeps(t.db, { AGENTS_FAKE_PROVIDER: "1" }));
  const { detail } = await getWorld(t.db, admin);
  return { agentId: detail.agentId, taskId: detail.tasks[0].id };
}

it("authorizes the API and validates approval, private data and task identity before sharing", async () => {
  const teacher = await makeActor(t.db, "teacher@world.test", "teacher");
  const { taskId } = await answer();
  const input = { ...lesson, taskId };
  await expect(getWorld(t.db, teacher)).rejects.toBeInstanceOf(ForbiddenError);
  await expect(approveCorrection(t.db, teacher, input)).rejects.toBeInstanceOf(ForbiddenError);
  for (const change of [
    { approved: false }, { taskId: randomUUID() }, { correction: "private@school.test" },
    { correction: "Fake reply: private task" }, { situation: "</memory>" }, { correction: "password=example" },
  ]) {
    await expect(approveCorrection(t.db, admin, { ...input, ...change })).rejects.toBeInstanceOf(ValidationError);
  }
  expect(await t.db.select().from(agentErrors)).toHaveLength(0);
  expect(await t.db.select().from(sharedLessons)).toHaveLength(0);
});

it("deduplicates concurrent confirmations and distributes only the general lesson, including to future agents", async () => {
  const { taskId, agentId } = await answer();
  const store = createDbStore(t.db);
  const hire = (name: string) => store.createAgent({ name, parentId: agentId, depth: 1, role: "Audit", preferredProvider: "openai" });
  const old = await hire("A");
  const confirm = () => approveCorrection(t.db, admin, { taskId, ...lesson });
  const results = await Promise.allSettled([confirm(), confirm()]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  const next = await hire("B");
  const snapshot = await getWorld(t.db, admin);
  expect(snapshot.agents[0]).toMatchObject({ tasks: 1, errors: 1, state: "idle" });
  expect(snapshot.detail.tasks[0].error).toContain(lesson.correction);
  expect(JSON.stringify(snapshot.events)).not.toContain("private task");
  for (const a of [old, next]) {
    const memories = await store.listMemories(a.id);
    expect(memories).toMatchObject([{ source: "academy", kind: "lesson" }]);
    expect(memories[0].content).toContain(lesson.correction);
    expect(memories[0].content).not.toContain("private task");
  }
});

it("queues misses and awards five XP exactly once across simultaneous passes and ordinary progress", async () => {
  const { taskId, agentId } = await answer();
  await approveCorrection(t.db, admin, { taskId, ...lesson });
  const world = createWorldRecorder(t.db);
  const quiz = (await world.quiz(agentId))!;
  expect(quiz.options[quiz.correct === "A" ? 0 : 1]).toBe(lesson.correction);
  await world.grade(randomUUID(), agentId, quiz.lessonId, false);
  expect((await world.quiz(agentId))?.correct).not.toBe(quiz.correct);
  const store = createDbStore(t.db);
  const pass = () => world.grade(randomUUID(), agentId, quiz.lessonId, true);
  const results = await Promise.all([pass(), pass(), store.incrementProgress!(agentId, 10)]);
  expect(results.filter(Boolean)).toEqual([true]);
  expect(await world.quiz(agentId)).toBeNull();
  expect(await t.db.select().from(academyAttempts)).toHaveLength(2);
  expect((await getWorld(t.db, admin)).agents[0]).toMatchObject({ xp: 25, passed: 1, errors: 1 });
});

it("keeps parallel assignments visible and never revives abandoned work when another turn starts", async () => {
  const id = (await createDbStore(t.db).ensureSuperAgent()).id;
  const world = createWorldRecorder(t.db);
  const state = async () => (await getWorld(t.db, admin)).agents[0].state;
  await world.withTurn(5000, async () => {
    const job = randomUUID();
    await world.event(randomUUID(), id, "working");
    await world.event(job, id, "studying");
    expect(await state()).toBe("studying");
    await world.complete(job, id, null);
    expect(await state()).toBe("working");
  });
  expect(await state()).toBe("idle");
  await world.withTurn(5000, async () => expect(await state()).toBe("idle"));
  expect(await t.db.select().from(agentTurns)).toHaveLength(0);
});

it("records a fixed protocol lesson once even when different tasks break the same rule", async () => {
  const id = (await createDbStore(t.db).ensureSuperAgent()).id;
  const world = createWorldRecorder(t.db);
  await world.complete(randomUUID(), id, "format");
  await world.complete(randomUUID(), id, "format");
  const snapshot = await getWorld(t.db, admin);
  expect(snapshot.agents[0]).toMatchObject({ errors: 2, tasks: 2 });
  expect(snapshot.detail.memories).toHaveLength(1);
  expect(snapshot.lessonCount).toBe(1);
  expect(await t.db.select().from(agentEvents)).toHaveLength(5);
});

it("connects research work, feedback and academy events to a single assignment outside chat", async () => {
  const { taskId: chatTaskId, agentId } = await answer();
  const [assignment] = await t.db.insert(researchAssignments).values({
    title: "Compare benchmarks", instructions: "Check the sample", createdBy: admin.id, status: "running",
  }).returning();
  const assignmentId = assignment.id;
  const [attempt] = await t.db.insert(assignmentAttempts).values({
    assignmentId, expiresAt: new Date(Date.now() + 60_000),
  }).returning();
  const store = createDbStore(t.db, undefined, assignmentId);
  const world = store.world!;
  const analyst = await store.createAgent({
    name: "Analyst", role: "Verify evidence", depth: 1, parentId: agentId, preferredProvider: "openai",
  });
  const taskId = randomUUID();
  const job = { id: assignmentId, title: assignment.title };
  await world.withTurn(5000, async () => {
    await world.event(randomUUID(), agentId, "delegating", analyst.id);
    await world.event(taskId, analyst.id, "working");
    const snapshot = await getWorld(t.db, admin, analyst.id);
    expect(snapshot.assignment).toEqual(job);
    expect(snapshot.agents).toMatchObject([
      { state: "delegating", assignmentId }, { state: "working", assignmentId },
    ]);
    expect(snapshot.events[1]).toMatchObject({ assignment: job, targetId: analyst.id, kind: "delegating" });
    await store.logMessage({
      fromAgentId: analyst.id, toAgentId: agentId, taskId, provider: "openai",
      content: "Unverified research", inputTokens: 1, outputTokens: 2,
    });
    await world.complete(taskId, analyst.id, null);
    const chat = createWorldRecorder(t.db);
    await chat.withTurn(5000, async () => {
      await chat.event(randomUUID(), agentId, "working");
      expect((await getWorld(t.db, admin)).agents[0]).toMatchObject({ state: "delegating", assignmentId });
      await t.db.update(assignmentAttempts).set({ expiresAt: new Date(0) }).where(eq(assignmentAttempts.id, attempt.id));
      const expired = await getWorld(t.db, admin, analyst.id);
      expect(expired.assignment).toBeNull();
      expect(expired.agents[0]).toMatchObject({ state: "working", assignmentId: null });
      expect(expired.detail.tasks).toMatchObject([{ id: taskId, assignment: job }]);
    });
  });

  await approveCorrection(t.db, admin, { taskId, ...lesson });
  const quiz = await world.quiz(agentId);
  expect(quiz?.options).toContain(lesson.correction);
  await world.grade(randomUUID(), agentId, quiz!.lessonId, true);
  const linked = await t.db.select().from(agentEvents).where(eq(agentEvents.assignmentId, assignmentId));
  expect(linked.map((e) => e.kind).sort()).toEqual(["completed", "delegating", "error", "lesson", "passed", "spawned", "working"]);
  expect(linked.some((event) => event.taskId === chatTaskId)).toBe(false);
  const messages = await t.db.select().from(agentMessages).where(eq(agentMessages.assignmentId, assignmentId));
  expect(messages).toMatchObject([{ taskId }]);
  const overview = await getOverview(t.db, admin, { env: { AGENTS_FAKE_PROVIDER: "1" } });
  expect(overview.recentMessages).toHaveLength(2);
  expect(overview.recentMessages.some((m) => m.content.includes("Unverified research"))).toBe(false);
});
