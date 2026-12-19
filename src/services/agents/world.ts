import { and, count, desc, eq, gte, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import {
  academyAttempts, agentErrors, agentEvents, agentMemories, agentMessages,
  agents, dailyReviews, sharedLessons,
} from "@/db/schema";
import { lessonDraft, type WorldSnapshot, type WorldAgent } from "@/domain/agents/world";
import { todayIn } from "@/lib/today";
import { assertAdmin } from "@/services/admin";
import { ValidationError, type Actor, type Db } from "@/services/types";
import { createDbStore } from "./store";
import { lockWorld, recordError } from "./world-store";

const ZONE = "Asia/Tashkent";

// Only admin-authored, explicitly approved generalizations can travel between agents.
// Reject common private identifiers, credentials, and model prompt delimiters as a second line of defense.
const privateText = /[<>@]|https?:\/\/|(?:\d[\s().+-]*){8}|(?:sk-|ghp_|github_pat_|Bearer\s+|-----BEGIN |(?:password|api[_ -]?key|token|secret)\s*[:=])|[\w-]{32,}/i;
const general = (max: number) => z.string().trim().min(5).max(max)
  .refine((s) => !privateText.test(s), "Remove personal data, credentials, links and markup.");
const correctionSchema = z.object({
  taskId: z.uuid(),
  approved: z.literal(true),
  situation: general(160),
  correction: general(240),
});

export async function approveCorrection(db: Db, actor: Actor, input: unknown): Promise<void> {
  assertAdmin(actor);
  const result = correctionSchema.safeParse(input);
  if (!result.success) throw new ValidationError("Approve a general lesson without personal data, credentials, links or markup.");
  const { taskId, situation, correction } = result.data;
  await db.transaction(async (tx) => {
    await lockWorld(tx);
    const [task] = await tx.select({ agentId: agentEvents.agentId, answer: agentMessages.content })
      .from(agentEvents).innerJoin(agentMessages, eq(agentEvents.taskId, agentMessages.taskId))
      .where(and(eq(agentEvents.taskId, taskId), eq(agentEvents.kind, "completed")));
    if (!task) throw new ValidationError("Only completed answers can be reviewed.");
    const normalize = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
    const raw = normalize(task.answer);
    if (raw && [situation, correction].some((s) => normalize(s).includes(raw))) {
      throw new ValidationError("Describe the general lesson without copying the answer.");
    }
    const saved = await recordError(tx, { agentId: task.agentId, taskId, kind: "correction", confirmedBy: actor.id },
      lessonDraft(situation, correction));
    if (!saved) throw new ValidationError("This task already has a confirmed error.");
  });
}

const ev = agentEvents;
const time = (d: Date) => d.toISOString();

async function getDetail(db: Db, agentId: string): Promise<WorldSnapshot["detail"]> {
  const [tasks, memories] = await Promise.all([
    db.select({
      id: ev.taskId, at: ev.createdAt, answer: agentMessages.content, error: sharedLessons.content,
    }).from(ev).leftJoin(agentMessages, eq(agentMessages.taskId, ev.taskId))
      .leftJoin(agentErrors, eq(agentErrors.taskId, ev.taskId))
      .leftJoin(sharedLessons, eq(sharedLessons.id, agentErrors.lessonId))
      .where(and(eq(ev.agentId, agentId), eq(ev.kind, "completed"), isNotNull(ev.taskId)))
      .orderBy(desc(ev.id)).limit(20),
    db.select().from(agentMemories).where(eq(agentMemories.agentId, agentId))
      .orderBy(desc(agentMemories.createdAt), desc(agentMemories.id)).limit(50),
  ]);
  return {
    agentId,
    tasks: tasks.map((t) => ({ ...t, id: t.id!, at: time(t.at) })),
    memories: memories.map(({ kind, content, source, createdAt }) => ({ kind, content, source, at: time(createdAt) })),
  };
}

// Find the latest state for each unfinished task, not just the newest event of
// an agent. One child can receive two assignments and finish them out of order.
async function running(db: Db) {
  return db.execute<{ agentId: string; state: WorldAgent["state"] }>(sql`
    select distinct on (agent_id) agent_id as "agentId", kind as state
    from agent_events e join agent_turns lease on lease.id = e.turn_id
    where kind in ('working','reading','delegating','studying')
      and lease.expires_at > now()
      and not exists (select 1 from agent_events t where t.task_id = e.task_id
        and t.id > e.id and t.kind in ('completed','interrupted'))
    order by agent_id, e.id desc
  `);
}

export async function getWorld(db: Db, actor: Actor, selected?: string): Promise<WorldSnapshot> {
  assertAdmin(actor);
  const store = createDbStore(db);
  const root = await store.ensureSuperAgent();
  const agentId = selected && z.uuid().safeParse(selected).success ? selected : root.id;
  const day = todayIn(ZONE);
  const [roster, live, totals, passes, events, reviews, [lessons], detail] = await Promise.all([
    store.listAgents(),
    running(db),
    db.select({ agentId: ev.agentId, tasks: count(), errors: count(agentErrors.id) })
      .from(ev).leftJoin(agentErrors, eq(ev.taskId, agentErrors.taskId))
      .where(and(eq(ev.kind, "completed"), gte(ev.createdAt, sql`${day}::date::timestamp at time zone ${ZONE}`)))
      .groupBy(ev.agentId),
    db.select({ agentId: academyAttempts.agentId, n: count() }).from(academyAttempts)
      .where(eq(academyAttempts.passed, true)).groupBy(academyAttempts.agentId),
    db.select({ id: ev.id, agentId: ev.agentId, targetId: ev.targetId, kind: ev.kind, at: ev.createdAt, name: agents.name })
      .from(ev).innerJoin(agents, eq(agents.id, ev.agentId)).orderBy(desc(ev.id)).limit(60),
    db.select({
      day: dailyReviews.day, retiredId: dailyReviews.retiredId, retiredName: agents.name,
      successorId: dailyReviews.successorId, errors: dailyReviews.errors, tasks: dailyReviews.tasks,
    }).from(dailyReviews).leftJoin(agents, eq(agents.id, dailyReviews.retiredId))
      .orderBy(desc(dailyReviews.day)).limit(30),
    db.select({ n: count() }).from(sharedLessons),
    getDetail(db, agentId),
  ]);
  return {
    day, detail, reviews, lessonCount: lessons.n,
    events: events.map((e) => ({ ...e, at: time(e.at) })),
    agents: roster.map((agent) => {
      const stats = totals.find((t) => t.agentId === agent.id);
      return {
        ...agent,
        tasks: stats?.tasks ?? 0,
        errors: stats?.errors ?? 0,
        passed: passes.find((p) => p.agentId === agent.id)?.n ?? 0,
        state: live.find((s) => s.agentId === agent.id)?.state ?? "idle",
      };
    }),
  };
}
