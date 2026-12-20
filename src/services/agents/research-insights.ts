import { and, asc, count, desc, eq, gt, gte, ilike, isNotNull, lt, max, or, sql } from "drizzle-orm";
import {
  academyAttempts,
  agentErrors,
  agentEvents,
  agents,
  assignmentAttempts,
  researchAssignments,
  researchReports,
  researchSources,
  researchUsage,
  researchWorker,
  sharedLessons,
  users,
} from "@/db/schema";
import { DAILY_LIMIT } from "@/domain/agents/research";
import { addDays } from "@/domain/dates";
import { todayIn } from "@/lib/today";
import { assertAdmin } from "@/services/admin";
import type { Actor, Db } from "@/services/types";
import { simulateResearchReview } from "./daily";

const ZONE = "Asia/Tashkent";
const PAGE_SIZE = 10;

export async function getResearchReports(db: Db, actor: Actor, query: string, page = 1, selected?: string) {
  assertAdmin(actor);
  const q = query.trim().slice(0, 200);
  const pattern = "%" + q.replace(/[\\%_]/g, "\\$&") + "%";
  const number = Number.isSafeInteger(page) && page > 0 && page <= 1_000_000 ? page : 1;
  // One search result per assignment, with its full decision history available even
  // when the search terms only appear in an earlier report.
  const rows = await db
    .select({
      id: researchAssignments.id,
      title: researchAssignments.title,
      status: researchAssignments.status,
      at: max(researchReports.createdAt),
    })
    .from(researchAssignments)
    .innerJoin(researchReports, eq(researchReports.assignmentId, researchAssignments.id))
    .where(
      q
        ? or(
            ilike(researchAssignments.title, pattern),
            eq(sql`${researchAssignments.id}::text`, q.toLowerCase()),
            ilike(sql`${researchReports.body}::text`, pattern),
          )
        : undefined,
    )
    .groupBy(researchAssignments.id)
    .orderBy(desc(max(researchReports.createdAt)), asc(researchAssignments.id))
    .limit(PAGE_SIZE + 1)
    .offset((number - 1) * PAGE_SIZE);
  const list = rows.slice(0, PAGE_SIZE);
  const entry = list.find((row) => row.id === selected) ?? list[0];
  const results = { list, q, page: number, hasMore: rows.length > PAGE_SIZE };
  if (!entry) return { ...results, current: null };

  const [reports, sources, events] = await Promise.all([
    db
      .select({ report: researchReports, reviewer: users.name })
      .from(researchReports)
      .leftJoin(users, eq(researchReports.reviewedBy, users.id))
      .where(eq(researchReports.assignmentId, entry.id))
      .orderBy(desc(researchReports.createdAt), desc(researchReports.id)),
    db
      .select()
      .from(researchSources)
      .where(eq(researchSources.assignmentId, entry.id))
      .orderBy(asc(researchSources.sourceId)),
    db
      .select({
        id: agentEvents.id,
        at: agentEvents.createdAt,
        kind: agentEvents.kind,
        name: agents.name,
        agentId: agents.id,
        active: agents.status,
        error: agentErrors.kind,
      })
      .from(agentEvents)
      .innerJoin(agents, eq(agents.id, agentEvents.agentId))
      .leftJoin(agentErrors, and(eq(agentErrors.taskId, agentEvents.taskId), eq(agentEvents.kind, "completed")))
      .where(eq(agentEvents.assignmentId, entry.id))
      .orderBy(asc(agentEvents.id)),
  ]);
  return { ...results, current: { ...entry, reports, sources, events } };
}

export async function getResearchPerformance(db: Db, actor: Actor, now = new Date()) {
  assertAdmin(actor);
  const [assignmentCounts, [duration], roster, passed, [lessons], today, yesterday] = await Promise.all([
    db
      .select({ status: researchAssignments.status, n: count() })
      .from(researchAssignments)
      .groupBy(researchAssignments.status),
    db
      .select({
        seconds: sql<number | null>`avg(extract(epoch from
      ${assignmentAttempts.finishedAt} - ${assignmentAttempts.startedAt}))`.mapWith(Number),
      })
      .from(assignmentAttempts)
      .where(and(eq(assignmentAttempts.outcome, "review"), isNotNull(assignmentAttempts.finishedAt))),
    db
      .select({
        id: agents.id,
        name: agents.name,
        status: agents.status,
        level: agents.level,
        xp: agents.xp,
        answers: count(agentEvents.id),
        errors: count(agentErrors.id),
      })
      .from(agents)
      .leftJoin(
        agentEvents,
        and(
          eq(agents.id, agentEvents.agentId),
          eq(agentEvents.kind, "completed"),
          isNotNull(agentEvents.assignmentId),
        ),
      )
      .leftJoin(agentErrors, eq(agentErrors.taskId, agentEvents.taskId))
      .groupBy(agents.id)
      .having(or(eq(agents.status, "active"), gt(count(agentEvents.id), 0)))
      .orderBy(desc(count(agentEvents.id)), asc(agents.name)),
    db
      .select({ id: academyAttempts.agentId, n: count() })
      .from(academyAttempts)
      .where(eq(academyAttempts.passed, true))
      .groupBy(academyAttempts.agentId),
    db.select({ n: count() }).from(sharedLessons),
    simulateResearchReview(db, now),
    // Tashkent is UTC+05:00 throughout the year.
    simulateResearchReview(db, new Date(now.getTime() - 86_400_000)),
  ]);
  const counts = new Map(assignmentCounts.map((row) => [row.status, row.n]));
  const passes = new Map(passed.map((row) => [row.id, row.n]));
  return {
    completed: counts.get("completed") ?? 0,
    failed: counts.get("failed") ?? 0,
    review: counts.get("review") ?? 0,
    averageSeconds: duration.seconds,
    answers: roster.reduce((sum, row) => sum + row.answers, 0),
    errors: roster.reduce((sum, row) => sum + row.errors, 0),
    lessons: lessons.n,
    team: roster.map((row) => ({ ...row, passed: passes.get(row.id) ?? 0 })),
    simulations: [today, yesterday],
  };
}

export async function getResearchResources(db: Db, actor: Actor, now = new Date()) {
  assertAdmin(actor);
  const day = todayIn(ZONE, now);
  const [calls, [worker]] = await Promise.all([
    db
      .select({
        id: researchUsage.id,
        assignmentId: researchUsage.assignmentId,
        title: researchAssignments.title,
        input: researchUsage.inputTokens,
        output: researchUsage.outputTokens,
        estimated: researchUsage.estimated,
        provider: researchUsage.provider,
        model: researchUsage.model,
        status: researchUsage.status,
        stage: researchUsage.stage,
        at: researchUsage.createdAt,
      })
      .from(researchUsage)
      .innerJoin(researchAssignments, eq(researchUsage.assignmentId, researchAssignments.id))
      .where(
        and(
          gte(researchUsage.createdAt, sql`${day}::date::timestamp at time zone ${ZONE}`),
          lt(researchUsage.createdAt, sql`${addDays(day, 1)}::date::timestamp at time zone ${ZONE}`),
        ),
      )
      .orderBy(desc(researchUsage.createdAt)),
    db.select().from(researchWorker).where(eq(researchWorker.id, "local")),
  ]);
  const tokens = { estimated: 0, reported: 0 };
  for (const call of calls) {
    tokens[call.estimated ? "estimated" : "reported"] += call.input + call.output;
  }
  return {
    day,
    calls,
    tokens,
    remaining: Math.max(0, DAILY_LIMIT - calls.length),
    worker: worker ? { ...worker, stale: now.getTime() - worker.updatedAt.getTime() > 35_000 } : null,
  };
}
