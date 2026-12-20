import { AsyncLocalStorage } from "node:async_hooks";
import { and, asc, count, eq, lte, max, sql } from "drizzle-orm";
import { academyAttempts, agentErrors, agentEvents, agents, agentTurns, sharedLessons } from "@/db/schema";
import { awardXp } from "@/domain/agents/gamification";
import { ACADEMY_XP, lessonDraft, type WorldKind } from "@/domain/agents/world";
import type { Db } from "@/services/types";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

// Shared by registration, roster changes, broadcasts and the day boundary.
// Never hold a connection or a database lock across a model call.
export async function lockWorld(tx: Tx) {
  await tx.execute(sql`select pg_advisory_xact_lock(17301, 5)`);
}

export async function inheritLessons(tx: Tx, agentId: string) {
  await tx.execute(sql`
    insert into agent_memories (agent_id, lesson_id, kind, content, importance, source)
    select ${agentId}::uuid, id, 'lesson', content, 5, 'academy'
    from shared_lessons on conflict (agent_id, lesson_id) do nothing
  `);
}

export async function addProgress(tx: Tx, agentId: string, amount: number) {
  const [current] = await tx.select().from(agents).where(eq(agents.id, agentId)).for("update");
  if (!current || current.status !== "active") return;
  const { xp, level } = awardXp(current, amount);
  await tx.update(agents).set({ xp, level }).where(eq(agents.id, agentId));
}

const rules = {
  format: lessonDraft("Structured response required", "Return one valid JSON object with a non-empty reply and valid optional fields."),
  delegate: lessonDraft("Delegating a task", "Choose an existing direct child by name from the supplied team list."),
};

type Incident = {
  agentId: string;
  taskId: string;
  kind: keyof typeof rules | "correction";
  confirmedBy?: string;
};

// Caller holds lockWorld. Repeated mistakes count per task, while the same
// lesson is distributed and tested just once, even across generations.
export async function recordError(
  tx: Tx,
  incident: Incident,
  draft: ReturnType<typeof lessonDraft>,
  assignmentId: string | null,
) {
  const [existing] = await tx.select({ id: agentErrors.id }).from(agentErrors)
    .where(eq(agentErrors.taskId, incident.taskId));
  if (existing) return false;
  const [created] = await tx.insert(sharedLessons).values(draft).onConflictDoNothing().returning();
  const lesson = created ?? (await tx.select().from(sharedLessons).where(eq(sharedLessons.content, draft.content)))[0];
  await tx.insert(agentErrors).values({ ...incident, lessonId: lesson.id });
  const { agentId, taskId } = incident;
  await tx.insert(agentEvents).values({ assignmentId, agentId, taskId, kind: "error" });
  if (created) {
    await tx.execute(sql`
      insert into agent_memories (agent_id, lesson_id, kind, content, importance, source)
      select id, ${lesson.id}::uuid, 'lesson', ${lesson.content}, 5, 'academy'
      from agents where status = 'active' on conflict (agent_id, lesson_id) do nothing
    `);
    await tx.insert(agentEvents).values({ assignmentId, agentId, taskId, kind: "lesson" });
  }
  return true;
}

export type Quiz = {
  lessonId: string;
  question: string;
  options: [string, string];
  correct: "A" | "B";
};

export function createWorldRecorder(db: Db, assignmentId?: string) {
  const currentTurn = new AsyncLocalStorage<string>();
  return {
    async withTurn<T>(deadlineMs: number, run: () => Promise<T>): Promise<T> {
      const turn = await db.transaction(async (tx) => {
        await lockWorld(tx);
        await tx.delete(agentTurns).where(lte(agentTurns.expiresAt, new Date()));
        // Bounded lease lets an interrupted worker recover without a permanent block.
        const [row] = await tx.insert(agentTurns).values({
          expiresAt: new Date(Date.now() + deadlineMs + 60_000),
        }).returning();
        return row;
      });
      try {
        return await currentTurn.run(turn.id, run);
      } finally {
        await db.delete(agentTurns).where(eq(agentTurns.id, turn.id));
      }
    },

    async event(taskId: string, agentId: string, kind: WorldKind, targetId?: string) {
      await db.insert(agentEvents).values({ assignmentId, turnId: currentTurn.getStore(), taskId, agentId, kind, targetId });
    },

    async complete(taskId: string, agentId: string, violation: keyof typeof rules | null) {
      await db.transaction(async (tx) => {
        if (violation) await lockWorld(tx);
        await tx.insert(agentEvents).values({ assignmentId, turnId: currentTurn.getStore(), taskId, agentId, kind: "completed" });
        if (violation) await recordError(tx, { taskId, agentId, kind: violation }, rules[violation], assignmentId ?? null);
      });
    },

    async quiz(agentId: string): Promise<Quiz | null> {
      const l = sharedLessons;
      const a = academyAttempts;
      // Untested first, then the least recently missed. A pass permanently leaves the queue.
      const [lesson] = await db.select({
        id: l.id, question: l.question, answer: l.answer, content: l.content, tries: count(a.id),
      }).from(l).leftJoin(a, and(eq(a.lessonId, l.id), eq(a.agentId, agentId)))
        .groupBy(l.id).having(sql`count(*) filter (where ${a.passed}) = 0`)
        .orderBy(sql`${max(a.createdAt)} asc nulls first`, asc(l.createdAt), asc(l.id)).limit(1);
      if (!lesson) return null;
      const correctFirst = (parseInt(lesson.id[0], 16) + lesson.tries) % 2 === 0;
      const advice = lesson.answer ?? lesson.content;
      const distractor = "Keep using the previous approach without checking the relevant rule.";
      return {
        lessonId: lesson.id,
        question: lesson.question,
        options: correctFirst ? [advice, distractor] : [distractor, advice],
        correct: correctFirst ? "A" : "B",
      };
    },

    async grade(taskId: string, agentId: string, lessonId: string, passed: boolean) {
      return db.transaction(async (tx) => {
        const [added] = await tx.insert(academyAttempts).values({ taskId, agentId, lessonId, passed })
          .onConflictDoNothing().returning({ id: academyAttempts.id });
        if (!added) return false;
        if (passed) await addProgress(tx, agentId, ACADEMY_XP);
        await tx.insert(agentEvents).values({ assignmentId, taskId, agentId, kind: passed ? "passed" : "retry" });
        return passed;
      });
    },
  };
}

export type WorldRecorder = ReturnType<typeof createWorldRecorder>;
