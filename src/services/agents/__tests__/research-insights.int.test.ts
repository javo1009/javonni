import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  academyAttempts,
  agentErrors,
  agentEvents,
  assignmentAttempts,
  researchAssignments,
  researchReports,
  researchSources,
  researchUsage,
  researchWorker,
  sharedLessons,
} from "@/db/schema";
import { DAILY_LIMIT } from "@/domain/agents/research";
import { type Actor, ForbiddenError } from "@/services/types";
import { createTestDb, type TestDb } from "@/test/db";
import { makeActor } from "@/test/seed";
import { getResearchPerformance, getResearchReports, getResearchResources } from "../research-insights";
import { createDbStore } from "../store";

let t: TestDb;
let actor: Actor;
const now = new Date("2026-12-11T19:00:10Z");

beforeEach(async () => {
  t = await createTestDb();
  actor = await makeActor(t.db, "reviewer@insights.test", "admin");
});
afterEach(() => t.drop());

async function fixture() {
  const [task] = await t.db
    .insert(researchAssignments)
    .values({
      title: "100% uptime",
      instructions: "Study incidents",
      createdBy: actor.id,
      status: "completed",
    })
    .returning();
  const [attempt] = await t.db
    .insert(assignmentAttempts)
    .values({
      assignmentId: task.id,
      startedAt: new Date(now.getTime() - 4000),
      expiresAt: now,
      outcome: "review",
      finishedAt: now,
    })
    .returning();
  return { assignmentId: task.id, attemptId: attempt.id };
}

it("checks administrator access before reading reports, agent statistics or resource usage", async () => {
  const teacher = await makeActor(t.db, "teacher@insights.test", "teacher");
  await expect(getResearchReports(t.db, teacher, "")).rejects.toBeInstanceOf(ForbiddenError);
  await expect(getResearchPerformance(t.db, teacher)).rejects.toBeInstanceOf(ForbiddenError);
  await expect(getResearchResources(t.db, teacher)).rejects.toBeInstanceOf(ForbiddenError);
});

it("searches by ID, title and prior findings while keeping the whole decision history and evidence", async () => {
  const { assignmentId, attemptId } = await fixture();
  const [next] = await t.db
    .insert(assignmentAttempts)
    .values({ assignmentId, expiresAt: now, outcome: "review" })
    .returning();
  const body = {
    summary: "Outage analysis",
    risks: ["Recurrence"],
    recommendations: ["Monitor"],
    findings: [{ text: "Failures fell", sourceId: "S1", quote: "Fewer incidents" }],
  };
  await t.db.insert(researchReports).values([
    {
      assignmentId,
      attemptId,
      body,
      reviewedBy: actor.id,
      reviewedAt: now,
      decision: "revision",
      createdAt: new Date(now.getTime() - 1000),
      feedback: "Add context",
    },
    {
      assignmentId,
      attemptId: next.id,
      body: { ...body, summary: "Final analysis" },
      reviewedBy: actor.id,
      reviewedAt: now,
      decision: "approved",
      createdAt: now,
    },
  ]);
  await t.db
    .insert(researchSources)
    .values({ assignmentId, sourceId: "S1", title: "Records", content: "Fewer incidents" });
  for (const q of [assignmentId, "100%", "FAILURES", "outage"]) {
    const results = await getResearchReports(t.db, actor, q);
    expect(results.list).toHaveLength(1);
    expect(results.current?.reports).toMatchObject([
      { report: { decision: "approved" }, reviewer: "reviewer" },
      { report: { decision: "revision", feedback: "Add context" } },
    ]);
    expect(results.current?.sources[0].content).toBe("Fewer incidents");
  }
  expect((await getResearchReports(t.db, actor, "1%0")).current).toBeNull();
});

it("counts every reservation since Tashkent midnight and separates estimates from reported tokens", async () => {
  const attempt = await fixture();
  const call = { ...attempt, stage: "report", provider: "codex", createdAt: now };
  await t.db
    .insert(researchUsage)
    .values([
      { ...call, createdAt: new Date("2026-12-11T18:59:59Z"), inputTokens: 1000 },
      { ...call, status: "failed" },
      {
        ...call,
        createdAt: new Date("2026-12-11T19:00:00Z"),
        status: "success",
        inputTokens: 10,
        outputTokens: 9,
        response: "private",
      },
      { ...call, status: "success", estimated: true, inputTokens: 12, outputTokens: 5 },
      call,
    ]);
  await t.db
    .insert(researchWorker)
    .values({ id: "local", status: "ready", mode: "codex", detail: "Online", updatedAt: now });
  const data = await getResearchResources(t.db, actor, now);
  expect(data).toMatchObject({
    day: "2026-12-12",
    remaining: DAILY_LIMIT - 4,
    tokens: { reported: 19, estimated: 17 },
    worker: { stale: false },
  });
  expect(JSON.stringify(data)).not.toContain("private");
  expect((await getResearchResources(t.db, actor, new Date(now.getTime() + 40_000))).worker?.stale).toBe(true);
});

it("counts research answers without including chat, outages or academy attempts in the error rate", async () => {
  const empty = await getResearchPerformance(t.db, actor, now);
  expect(empty.averageSeconds).toBeNull();
  const { assignmentId } = await fixture();
  const store = createDbStore(t.db);
  const root = await store.ensureSuperAgent();
  const agentId = (
    await store.createAgent({
      parentId: root.id,
      preferredProvider: "openai",
      depth: 1,
      name: "Research Analyst",
      role: "Analyze",
    })
  ).id;
  const taskId = randomUUID();
  await t.db.insert(agentEvents).values([
    { agentId, assignmentId, kind: "completed", taskId, createdAt: now },
    { agentId, assignmentId, kind: "interrupted", taskId: randomUUID(), createdAt: now },
    { agentId, kind: "completed", taskId: randomUUID(), createdAt: now },
  ]);
  const [lesson] = await t.db
    .insert(sharedLessons)
    .values({ content: "Read carefully", question: "Why?" })
    .returning();
  await t.db.insert(agentErrors).values({ agentId, taskId, kind: "correction", lessonId: lesson.id });
  await t.db.insert(academyAttempts).values({ agentId, taskId: randomUUID(), passed: true, lessonId: lesson.id });
  const data = await getResearchPerformance(t.db, actor, now);
  expect(data).toMatchObject({ answers: 1, errors: 1, averageSeconds: 4, completed: 1, lessons: 1 });
  expect(data.team[0]).toMatchObject({ id: agentId, passed: 1, answers: 1, errors: 1 });
  expect(data.simulations[0].candidate).toMatchObject({ id: agentId, errors: 1 });
});
