import { and, asc, count, desc, eq, gt, sql } from "drizzle-orm";
import {
  assignmentAttempts as attempts, researchAssignments as tasks, researchReports, researchUsage as usage,
} from "@/db/schema";
import { ASSIGNMENT_LIMIT, DAILY_LIMIT, type ResearchReport } from "@/domain/agents/research";
import type { Db } from "@/services/types";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Assignment = typeof tasks.$inferSelect;
export type Job = { assignment: Assignment; attemptId: string };
type Outcome = "paused" | "failed" | "review" | "interrupted";
export class QueueStop extends Error {
  constructor(public reason: "cancelled" | "limit" | "budget" | "offline", message: string) {
    super(message);
  }
}
export const dailyPause = "Daily limit reached. Work resumes at midnight in Tashkent.";
const expiry = sql`clock_timestamp() + interval '45 seconds'`;

// The lock protects claims and reservations only. No transaction spans a network or CLI call.
async function lock(tx: Tx) {
  await tx.execute(sql`select pg_advisory_xact_lock(17301, 8)`);
}

async function spentToday(tx: Tx) {
  const [{ calls }] = await tx.select({ calls: count() }).from(usage).where(sql`
    ${usage.createdAt} >= date_trunc('day', now(), 'Asia/Tashkent')
  `);
  return calls >= DAILY_LIMIT;
}

async function settle(tx: Tx, job: Job, outcome: Outcome, error: string | null, report?: ResearchReport) {
  const { assignment, attemptId } = job;
  const status = outcome === "review" || outcome === "failed" ? outcome : "queued";
  const [updated] = await tx.update(tasks).set({ status, error, updatedAt: sql`now()` })
    .where(and(eq(tasks.id, assignment.id), eq(tasks.status, "running"))).returning({ id: tasks.id });
  await tx.update(attempts).set({
    outcome: updated ? outcome : "cancelled", error: updated ? error : null, finishedAt: sql`now()`,
  }).where(eq(attempts.id, attemptId));
  await tx.update(usage).set({ status: "failed" })
    .where(and(eq(usage.attemptId, attemptId), eq(usage.status, "reserved")));
  if (updated && report) {
    await tx.insert(researchReports).values({ assignmentId: assignment.id, attemptId, body: report });
  }
  return !!updated;
}

export async function claimResearch(db: Db, available: boolean): Promise<Job | "busy" | "idle" | "offline" | "budget"> {
  return db.transaction(async (tx) => {
    await lock(tx);
    const [active] = await tx.select({
      attemptId: attempts.id, assignment: tasks, live: sql<boolean>`${attempts.expiresAt} > now()`,
    }).from(attempts).innerJoin(tasks, eq(tasks.id, attempts.assignmentId))
      .where(eq(attempts.outcome, "running")).for("update");
    if (active) {
      if (active.live) return "busy";
      await settle(tx, active, "interrupted", "Worker disconnected. Resuming from saved progress.");
    }
    if (!available) return "offline";
    if (await spentToday(tx)) return "budget";
    const [next] = await tx.select().from(tasks).where(eq(tasks.status, "queued"))
      .orderBy(desc(tasks.priority), asc(tasks.createdAt), asc(tasks.id)).limit(1).for("update");
    if (!next) return "idle";
    const [assignment] = await tx.update(tasks).set({ status: "running", updatedAt: sql`now()`, error: null })
      .where(eq(tasks.id, next.id)).returning();
    const [attempt] = await tx.insert(attempts).values({ assignmentId: next.id, expiresAt: expiry }).returning();
    return { assignment, attemptId: attempt.id };
  });
}

const owned = (id: string) => and(eq(attempts.id, id), eq(attempts.outcome, "running"), gt(attempts.expiresAt, sql`now()`));

export async function renewJob(db: Db, job: Job) {
  const rows = await db.update(attempts).set({ expiresAt: expiry }).where(owned(job.attemptId)).returning({ id: attempts.id });
  return rows.length === 1;
}

export async function reserveResearch(db: Db, job: Job, provider: string, stage: string) {
  return db.transaction(async (tx) => {
    await lock(tx);
    const assignmentId = job.assignment.id;
    const [active] = await tx.select({ status: tasks.status }).from(attempts)
      .innerJoin(tasks, eq(tasks.id, attempts.assignmentId))
      .where(and(owned(job.attemptId), eq(tasks.id, assignmentId))).for("update");
    if (active?.status !== "running") throw new QueueStop("cancelled", "Assignment stopped.");
    const [{ used }] = await tx.select({ used: count() }).from(usage).where(eq(usage.assignmentId, assignmentId));
    if (used >= ASSIGNMENT_LIMIT) throw new QueueStop("limit", "Assignment provider limit reached.");
    if (await spentToday(tx)) throw new QueueStop("budget", dailyPause);
    const [row] = await tx.insert(usage).values({ assignmentId, attemptId: job.attemptId, provider, stage })
      .returning({ id: usage.id });
    return row.id;
  });
}

export async function finishResearch(
  db: Db, job: Job, result: { report: ResearchReport } | { outcome: "paused" | "failed"; error: string },
) {
  return db.transaction(async (tx) => {
    await lock(tx);
    const [held] = await tx.select().from(attempts).where(owned(job.attemptId)).for("update");
    if (!held || held.assignmentId !== job.assignment.id) return false;
    return "report" in result
      ? settle(tx, job, "review", null, result.report)
      : settle(tx, job, result.outcome, result.error);
  });
}
