import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, it } from "vitest";
import { assignmentAttempts, auditLog, researchAssignments, researchReports, researchUsage } from "@/db/schema";
import { ASSIGNMENT_LIMIT } from "@/domain/agents/research";
import { ForbiddenError, ValidationError, type Actor } from "@/services/types";
import { createTestDb, type TestDb } from "@/test/db";
import { makeActor } from "@/test/seed";
import {
  createAssignment,
  getAssignment,
  getAssignmentBoard,
  updateAssignment,
  type AssignmentBrief,
} from "../assignments";

let t: TestDb;
let actor: Actor;
const input: AssignmentBrief = {
  title: "Assess rollout",
  instructions: "Identify the launch blockers.",
  criteria: "Cite all findings.",
  priority: 2,
  status: "backlog",
  referenceText: "An integration test is pending.",
};

beforeEach(async () => {
  t = await createTestDb();
  actor = await makeActor(t.db, "admin@assignments.test", "admin");
});
afterEach(() => t.drop());

it("restricts every read and write to admins and validates the brief before saving", async () => {
  const teacher = await makeActor(t.db, "teacher@assignments.test", "teacher");
  await expect(createAssignment(t.db, teacher, input)).rejects.toBeInstanceOf(ForbiddenError);
  await expect(getAssignmentBoard(t.db, teacher)).rejects.toBeInstanceOf(ForbiddenError);
  await expect(getAssignment(t.db, teacher, randomUUID())).rejects.toBeInstanceOf(ForbiddenError);
  await expect(updateAssignment(t.db, teacher, randomUUID(), { action: "queue" })).rejects.toBeInstanceOf(
    ForbiddenError,
  );
  for (const invalid of [
    { title: " " },
    { criteria: "" },
    { priority: 4 },
    { instructions: "\0" },
    { referenceText: " " },
    { referenceText: "x".repeat(12001) },
    { repository: "owner/.." },
    { repository: "https://example.org/a" },
  ]) {
    await expect(createAssignment(t.db, actor, { ...input, ...invalid })).rejects.toBeInstanceOf(ValidationError);
  }
  expect(await getAssignmentBoard(t.db, actor)).toEqual([]);
});

it("queues by priority, exposes no source text on the board and preserves attempts on cancellation", async () => {
  const first = await createAssignment(t.db, actor, input);
  const { id } = await createAssignment(t.db, actor, { ...input, referenceText: "", repository: "owner/repo" });
  await updateAssignment(t.db, actor, id, { action: "priority", priority: 3 });
  await updateAssignment(t.db, actor, id, { action: "queue" });
  const board = await getAssignmentBoard(t.db, actor);
  expect(board).toMatchObject([
    { id, status: "queued" },
    { id: first.id, status: "backlog" },
  ]);
  expect(board[0]).not.toHaveProperty("referenceText");
  await t.db.update(researchAssignments).set({ status: "running" }).where(eq(researchAssignments.id, id));
  await t.db.insert(assignmentAttempts).values({ assignmentId: id, expiresAt: new Date(Date.now() + 60000) });
  await updateAssignment(t.db, actor, id, { action: "cancel" });
  await expect(updateAssignment(t.db, actor, id, { action: "retry" })).rejects.toBeInstanceOf(ValidationError);
  expect(await getAssignment(t.db, actor, id)).toMatchObject({
    task: { status: "cancelled" },
    attempts: [{ outcome: "running" }],
  });
});

async function makeReport(id: string) {
  await t.db.update(researchAssignments).set({ status: "review" }).where(eq(researchAssignments.id, id));
  const [attempt] = await t.db
    .insert(assignmentAttempts)
    .values({
      assignmentId: id,
      expiresAt: new Date(),
      finishedAt: new Date(),
      outcome: "review",
    })
    .returning();
  const [report] = await t.db
    .insert(researchReports)
    .values({
      assignmentId: id,
      attemptId: attempt.id,
      body: {
        summary: "Pending",
        findings: [{ text: "Test", quote: "pending", sourceId: "S1" }],
        risks: ["Delay"],
        recommendations: ["Run the test"],
      },
    })
    .returning();
  return report;
}

it("requeues feedback, rejects stale approvals and records a single decision per version", async () => {
  const { id } = await createAssignment(t.db, actor, { ...input, status: "queued" });
  const old = await makeReport(id);
  const feedback = "Check launch timing";
  await updateAssignment(t.db, actor, id, { action: "revise", reportId: old.id, feedback });
  expect((await getAssignment(t.db, actor, id))?.task).toMatchObject({ status: "queued", feedback });
  const current = await makeReport(id);
  await expect(updateAssignment(t.db, actor, id, { action: "approve", reportId: old.id })).rejects.toBeInstanceOf(
    ValidationError,
  );
  const approve = () => updateAssignment(t.db, actor, id, { action: "approve", reportId: current.id });
  const decisions = await Promise.allSettled([approve(), approve()]);
  expect(decisions.filter((d) => d.status === "fulfilled")).toHaveLength(1);
  expect((await getAssignment(t.db, actor, id))?.task.status).toBe("completed");
  expect(await t.db.select().from(researchReports).orderBy(researchReports.createdAt)).toMatchObject([
    { id: old.id, feedback, decision: "revision", reviewedBy: actor.id },
    { id: current.id, decision: "approved", reviewedBy: actor.id },
  ]);
  expect(await t.db.select().from(auditLog).where(eq(auditLog.entityId, id))).toHaveLength(3);
});

it("retains spent calls when retrying and blocks revision at the lifetime limit without blocking approval", async () => {
  const { id } = await createAssignment(t.db, actor, input);
  await t.db.update(researchAssignments).set({ status: "failed", error: "Outage" });
  await updateAssignment(t.db, actor, id, { action: "retry" });
  expect((await getAssignment(t.db, actor, id))?.task).toMatchObject({ status: "queued", error: null });
  const report = await makeReport(id);
  await t.db.insert(researchUsage).values(
    Array.from({ length: ASSIGNMENT_LIMIT }, () => ({
      assignmentId: id,
      attemptId: report.attemptId,
      provider: "test",
      stage: "review",
      status: "failed",
    })),
  );
  await expect(
    updateAssignment(t.db, actor, id, {
      action: "revise",
      reportId: report.id,
      feedback: "Retry",
    }),
  ).rejects.toBeInstanceOf(ValidationError);
  await updateAssignment(t.db, actor, id, { action: "approve", reportId: report.id });
  expect((await getAssignment(t.db, actor, id))?.calls).toHaveLength(ASSIGNMENT_LIMIT);
});
