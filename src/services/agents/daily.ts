import { and, asc, countDistinct, desc, eq, getTableColumns, gt, gte, isNotNull, lt, notInArray, sql } from "drizzle-orm";
import { agentErrors, agentEvents, agents, agentTurns, dailyReviews } from "@/db/schema";
import { addDays, eachDay } from "@/domain/dates";
import { todayIn } from "@/lib/today";
import type { Db } from "@/services/types";
import { inheritLessons, lockWorld } from "./world-store";

const ZONE = "Asia/Tashkent";
const midnight = (day: string) => sql`(${day}::date::timestamp at time zone ${ZONE})`;
type Review = Omit<typeof dailyReviews.$inferSelect, "createdAt">;
type Result = { status: "busy" } | { status: "done"; reviews: Review[] };

/**
 * Close completed calendar days in order. Holding the same lock as turn registration
 * prevents a new turn from picking up a team halfway through a succession.
 */
export async function reviewDaily(db: Db, now = new Date(), dryRun = false): Promise<Result> {
  const today = todayIn(ZONE, now);
  const yesterday = addDays(today, -1);
  return db.transaction(async (tx) => {
    await lockWorld(tx);
    const [last] = await tx.select({ day: dailyReviews.day }).from(dailyReviews).orderBy(desc(dailyReviews.day)).limit(1);
    if (last && last.day >= yesterday) return { status: "done", reviews: [] };

    const [active] = await tx.select({ id: agentTurns.id }).from(agentTurns).where(gt(agentTurns.expiresAt, now)).limit(1);
    if (active) return { status: "busy" };

    // First installation may already have several days of completed work.
    let start = yesterday;
    if (last) {
      start = addDays(last.day, 1);
    } else {
      const [first] = await tx
        .select({ at: agentEvents.createdAt })
        .from(agentEvents)
        .where(and(eq(agentEvents.kind, "completed"), lt(agentEvents.createdAt, midnight(today))))
        .orderBy(asc(agentEvents.createdAt))
        .limit(1);
      if (first) start = todayIn(ZONE, first.at);
    }

    const reviews: Review[] = [];
    const simulatedRetirements: string[] = [];
    for (const day of eachDay(start, yesterday)) {
      const errors = countDistinct(agentErrors.taskId);
      const tasks = countDistinct(agentEvents.taskId);
      const [candidate] = await tx
        .select({ ...getTableColumns(agents), errors, tasks })
        .from(agents)
        .innerJoin(agentEvents, eq(agents.id, agentEvents.agentId))
        .leftJoin(agentErrors, and(eq(agentErrors.taskId, agentEvents.taskId), eq(agentErrors.agentId, agents.id)))
        .where(and(
          eq(agents.status, "active"),
          simulatedRetirements.length ? notInArray(agents.id, simulatedRetirements) : undefined,
          isNotNull(agents.parentId),
          eq(agentEvents.kind, "completed"),
          gte(agentEvents.createdAt, midnight(day)),
          lt(agentEvents.createdAt, midnight(addDays(day, 1))),
        ))
        .groupBy(agents.id)
        .having(gt(errors, 0))
        // For equal positive error counts fewer tasks means a higher error rate.
        .orderBy(desc(errors), asc(tasks), asc(agents.id))
        .limit(1);

      const review: Review = {
        day,
        retiredId: candidate?.id ?? null,
        successorId: null,
        errors: candidate?.errors ?? 0,
        tasks: candidate?.tasks ?? 0,
      };
      reviews.push(review);
      if (dryRun) {
        if (candidate) simulatedRetirements.push(candidate.id);
        continue;
      }
      if (candidate) {
        const { id, name, role, parentId, depth, preferredProvider } = candidate;
        await tx.update(agents).set({ status: "retired" }).where(eq(agents.id, id));
        const [successor] = await tx.insert(agents).values({ name, role, parentId, depth, preferredProvider }).returning();
        await tx.update(agents).set({ parentId: successor.id })
          .where(and(eq(agents.parentId, id), eq(agents.status, "active")));
        await inheritLessons(tx, successor.id);
        await tx.insert(agentEvents).values([
          { kind: "retired", agentId: id, targetId: successor.id },
          { kind: "spawned", agentId: successor.id },
        ]);
        review.successorId = successor.id;
      }
      await tx.insert(dailyReviews).values(review);
    }
    return { status: "done", reviews };
  });
}
