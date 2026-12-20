import { and, count, desc, eq, isNull } from "drizzle-orm";
import * as z from "zod";
import {
  assignmentAttempts,
  auditLog,
  researchAssignments as tasks,
  researchReports,
  researchUsage,
} from "@/db/schema";
import { ASSIGNMENT_LIMIT, isPublicRepo, type AssignmentStatus } from "@/domain/agents/research";
import { assertAdmin } from "@/services/admin";
import { NotFoundError, ValidationError, type Actor, type Db } from "@/services/types";

const priority = z.int().min(1).max(3);
const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine((s) => !s.includes("\0"), "Remove null characters.");
const brief = z
  .object({
    title: text(120).min(1, "Enter a task title."),
    instructions: text(4000).min(1, "Describe the research task."),
    criteria: text(2000).min(1, "Enter acceptance criteria."),
    referenceText: text(12000).default(""),
    repository: text(140)
      .refine((s) => !s || isPublicRepo(s), "Use a public GitHub repository in owner/repo format.")
      .default(""),
    status: z.enum(["backlog", "queued"]),
    priority,
  })
  .refine((b) => b.referenceText || b.repository, "Paste reference text or specify a public GitHub repository.");
const command = z.discriminatedUnion("action", [
  z.object({ action: z.literal("priority"), priority }),
  z.object({ action: z.literal("queue") }),
  z.object({ action: z.literal("cancel") }),
  z.object({ action: z.literal("retry") }),
  z.object({ action: z.literal("approve"), reportId: z.uuid() }),
  z.object({
    action: z.literal("revise"),
    reportId: z.uuid(),
    feedback: text(2000).min(1, "Enter revision notes first."),
  }),
]);

export type AssignmentBrief = z.input<typeof brief>;
export type AssignmentCommand = z.input<typeof command>;

export async function createAssignment(db: Db, actor: Actor, input: AssignmentBrief) {
  assertAdmin(actor);
  const result = brief.safeParse(input);
  if (!result.success) throw new ValidationError(result.error.issues[0].message);
  return db.transaction(async (tx) => {
    const [task] = await tx
      .insert(tasks)
      .values({ ...result.data, createdBy: actor.id })
      .returning({ id: tasks.id });
    await tx.insert(auditLog).values({
      actorId: actor.id,
      action: "create",
      entity: "research_assignment",
      entityId: task.id,
      meta: { status: result.data.status, priority: result.data.priority },
    });
    return task;
  });
}

const allowed: Record<AssignmentCommand["action"], AssignmentStatus[]> = {
  priority: ["backlog", "queued", "failed"],
  queue: ["backlog"],
  cancel: ["backlog", "queued", "running", "review", "failed"],
  retry: ["failed"],
  approve: ["review"],
  revise: ["review"],
};

export async function updateAssignment(db: Db, actor: Actor, id: string, input: AssignmentCommand) {
  assertAdmin(actor);
  const result = command.safeParse(input);
  if (!result.success) throw new ValidationError(result.error.issues[0].message);
  if (!z.uuid().safeParse(id).success) throw new NotFoundError();
  const cmd = result.data;
  await db.transaction(async (tx) => {
    // Serialize against the worker's claim, publication and other administrators.
    const [task] = await tx.select({ status: tasks.status }).from(tasks).where(eq(tasks.id, id)).for("update");
    if (!task) throw new NotFoundError();
    if (!allowed[cmd.action].includes(task.status)) {
      throw new ValidationError("The task has changed. Refresh the board and try again.");
    }
    const updatedAt = new Date();
    const patch: Partial<typeof tasks.$inferInsert> = { updatedAt };
    if (cmd.action === "priority") {
      patch.priority = cmd.priority;
    } else if (cmd.action === "cancel") {
      patch.status = "cancelled";
    } else {
      if (cmd.action !== "approve") {
        const [{ used }] = await tx
          .select({ used: count() })
          .from(researchUsage)
          .where(eq(researchUsage.assignmentId, id));
        if (used >= ASSIGNMENT_LIMIT) throw new ValidationError("This task has used all its provider calls.");
      }
      patch.error = null;
      patch.status = cmd.action === "approve" ? "completed" : "queued";
      if (cmd.action === "approve" || cmd.action === "revise") {
        const feedback = cmd.action === "revise" ? cmd.feedback : "";
        const [report] = await tx
          .update(researchReports)
          .set({
            reviewedBy: actor.id,
            reviewedAt: updatedAt,
            feedback,
            decision: cmd.action === "approve" ? "approved" : "revision",
          })
          .where(
            and(
              eq(researchReports.id, cmd.reportId),
              eq(researchReports.assignmentId, id),
              isNull(researchReports.decision),
            ),
          )
          .returning({ id: researchReports.id });
        if (!report) throw new ValidationError("This report is no longer awaiting review.");
        if (cmd.action === "revise") patch.feedback = feedback;
      }
    }
    await tx.update(tasks).set(patch).where(eq(tasks.id, id));
    await tx.insert(auditLog).values({
      actorId: actor.id,
      action: cmd.action,
      entity: "research_assignment",
      entityId: id,
      meta: { from: task.status, to: patch.status ?? task.status, priority: patch.priority },
    });
  });
}

export async function getAssignmentBoard(db: Db, actor: Actor) {
  assertAdmin(actor);
  return db
    .select({
      id: tasks.id,
      title: tasks.title,
      status: tasks.status,
      priority: tasks.priority,
      createdAt: tasks.createdAt,
      repository: tasks.repository,
    })
    .from(tasks)
    .orderBy(desc(tasks.priority), tasks.createdAt, tasks.id);
}

export async function getAssignment(db: Db, actor: Actor, id: string) {
  assertAdmin(actor);
  if (!z.uuid().safeParse(id).success) return null;
  return db.transaction(
    async (tx) => {
      const [task] = await tx.select().from(tasks).where(eq(tasks.id, id));
      if (!task) return null;
      const attempts = await tx
        .select()
        .from(assignmentAttempts)
        .where(eq(assignmentAttempts.assignmentId, id))
        .orderBy(desc(assignmentAttempts.startedAt));
      const calls = await tx
        .select({
          id: researchUsage.id,
          stage: researchUsage.stage,
          status: researchUsage.status,
          attemptId: researchUsage.attemptId,
        })
        .from(researchUsage)
        .where(eq(researchUsage.assignmentId, id))
        .orderBy(researchUsage.createdAt);
      const [report] = await tx
        .select({ id: researchReports.id, body: researchReports.body })
        .from(researchReports)
        .where(eq(researchReports.assignmentId, id))
        .orderBy(desc(researchReports.createdAt))
        .limit(1);
      return { task, attempts, calls, report };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
