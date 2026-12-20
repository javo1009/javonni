import { and, eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  agentErrors, agentEvents, assignmentAttempts, researchAssignments as tasks, researchReports,
  researchUsage as usage, researchWorker,
} from "@/db/schema";
import { ProviderHttpError } from "@/domain/agents/types";
import type { Actor } from "@/services/types";
import { createTestDb, type TestDb } from "@/test/db";
import { makeActor } from "@/test/seed";
import { createAssignment, updateAssignment } from "../assignments";
import { createResearchDemo } from "../research-demo";
import { claimResearch, finishResearch, reserveResearch } from "../research-queue";
import { createResearchWorker } from "../research-worker";

let t: TestDb;
let admin: Actor;
beforeEach(async () => {
  t = await createTestDb();
  admin = await makeActor(t.db, "admin@worker.test", "admin");
});
afterEach(() => t.drop());

const queue = (priority = 2) => createAssignment(t.db, admin, {
  title: "Pilot", instructions: "Assess library hours.", criteria: "Quote opening hours.",
  referenceText: "Saturday opening hours are 9am until noon.", priority, status: "queued",
});
const task = async (id: string) => (await t.db.select().from(tasks).where(eq(tasks.id, id)))[0];

it("serializes concurrent workers, prioritizes high then oldest, and versions re-reviewed work", async () => {
  const low = await queue(1);
  const high = await queue(3);
  const later = await queue(3);
  const demo = createResearchDemo();
  const worker = createResearchWorker(t.db, {
    ...demo, async complete(req) {
      const calls = await t.db.select().from(usage).where(eq(usage.status, "reserved"));
      expect(calls.map((c) => c.stage)).toEqual([req.researchStage]);
      expect(await createResearchWorker(t.db, demo).tick()).toBe("busy");
      return demo.complete(req);
    },
  });
  expect(await worker.tick()).toBe("review");
  expect((await task(high.id)).status).toBe("review");
  expect((await task(later.id)).status).toBe("queued");
  expect((await task(low.id)).status).toBe("queued");
  const [report] = await t.db.select().from(researchReports);
  await updateAssignment(t.db, admin, high.id, { action: "revise", feedback: "Add risks", reportId: report.id });
  expect(await worker.tick()).toBe("review");
  const reports = await t.db.select().from(researchReports).orderBy(researchReports.createdAt);
  expect(reports.map((r) => r.decision)).toEqual(["revision", null]);
  await updateAssignment(t.db, admin, high.id, { action: "approve", reportId: reports[1].id });
  expect((await task(high.id)).status).toBe("completed");
  const calls = await t.db.select().from(usage);
  expect(calls).toHaveLength(5);
  expect(calls.every((c) => c.estimated)).toBe(true);
});

it("recovers an expired attempt, fences the old worker and preserves finished results", async () => {
  const { id } = await queue();
  const old = await claimResearch(t.db, true);
  if (typeof old === "string") throw new Error(old);
  await reserveResearch(t.db, old, "offline-demo", "research");
  await t.db.update(assignmentAttempts).set({ expiresAt: sql`now() - interval '1 minute'` });
  const worker = createResearchWorker(t.db, createResearchDemo());
  expect(await worker.tick()).toBe("review");
  expect(await finishResearch(t.db, old, { outcome: "failed", error: "late" })).toBe(false);
  await expect(reserveResearch(t.db, old, "offline-demo", "technical")).rejects.toThrow("stopped");
  expect(await worker.tick()).toBe("idle");
  expect((await task(id)).status).toBe("review");
  expect(await t.db.select().from(researchReports)).toHaveLength(1);
  expect((await t.db.select().from(assignmentAttempts).orderBy(assignmentAttempts.startedAt)).map((a) => a.outcome))
    .toEqual(["interrupted", "review"]);
  expect(await t.db.select().from(usage)).toHaveLength(5);
});

it("cancellation during a provider call prevents later calls and publication", async () => {
  const { id } = await queue();
  const demo = createResearchDemo();
  const complete = vi.fn<typeof demo.complete>(async (req) => {
    await updateAssignment(t.db, admin, id, { action: "cancel" });
    return demo.complete(req);
  });
  expect(await createResearchWorker(t.db, { ...demo, complete }).tick()).toBe("cancelled");
  expect(complete).toHaveBeenCalledTimes(1);
  expect((await task(id)).status).toBe("cancelled");
  expect(await t.db.select().from(researchReports)).toHaveLength(0);
  expect(await t.db.select().from(agentErrors)).toHaveLength(0);
});

it("pauses on missing or rejected login without leaking provider text or counting errors", async () => {
  const { id } = await queue();
  const demo = createResearchDemo();
  let loggedIn = false;
  const complete = vi.fn(async () => {
    throw new ProviderHttpError({ provider: "openai", status: 401, body: "PRIVATE" });
  });
  const worker = createResearchWorker(t.db, { ...demo, transport: "cli", checkLogin: async () => loggedIn, complete });
  expect(await worker.tick()).toBe("offline");
  expect(complete).not.toHaveBeenCalled();
  loggedIn = true;
  expect(await worker.tick()).toBe("offline");
  expect(await worker.tick()).toBe("offline");
  expect(complete).toHaveBeenCalledTimes(1);
  expect((await task(id)).status).toBe("queued");
  expect((await task(id)).error).not.toContain("PRIVATE");
  expect((await t.db.select().from(researchWorker))[0].status).toBe("offline");
  expect(await t.db.select().from(agentErrors)).toHaveLength(0);
});

it("counts failed calls through retries and stops at six despite races", async () => {
  const { id } = await queue();
  const complete = vi.fn(async () => {
    throw new ProviderHttpError({ provider: "openai", status: 0, body: "timed out" });
  });
  const worker = createResearchWorker(t.db, { ...createResearchDemo(), complete });
  expect(await worker.tick()).toBe("failed");
  expect((await task(id)).error).toContain("timed out");
  await updateAssignment(t.db, admin, id, { action: "retry" });
  const active = await claimResearch(t.db, true);
  if (typeof active === "string") throw new Error(active);
  const race = await Promise.allSettled(Array.from({ length: 8 }, () => reserveResearch(t.db, active, "codex", "research")));
  expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(5);
  expect(await t.db.select().from(usage)).toHaveLength(6);
  expect(await t.db.select().from(agentErrors)).toHaveLength(0);
});

it("stops at 30 and resumes the next Tashkent day without repeating specialist calls or XP", async () => {
  for (let i = 0; i < 5; i++) {
    const { id } = await queue();
    const [attempt] = await t.db.insert(assignmentAttempts).values({
      assignmentId: id, outcome: "failed", expiresAt: new Date(),
    }).returning();
    await t.db.insert(usage).values(Array.from({ length: i === 4 ? 5 : 6 }, () => ({
      attemptId: attempt.id, assignmentId: id, provider: "codex", stage: "research", status: "failed",
    })));
    await t.db.update(tasks).set({ status: "failed" }).where(eq(tasks.id, id));
  }
  const { id } = await queue();
  const worker = createResearchWorker(t.db, createResearchDemo());
  expect(await worker.tick()).toBe("budget");
  expect(await worker.tick()).toBe("budget");
  expect((await task(id)).status).toBe("queued");
  expect(await t.db.select().from(usage)).toHaveLength(30);
  await t.db.update(usage).set({ createdAt: sql`date_trunc('day', now(), 'Asia/Tashkent') - interval '1 second'` });
  expect(await worker.tick()).toBe("review");
  const calls = await t.db.select().from(usage).where(eq(usage.assignmentId, id));
  expect(calls.map((c) => c.stage).sort()).toEqual(["quality", "report", "research", "technical"]);
  expect(await t.db.select().from(agentEvents).where(and(eq(agentEvents.assignmentId, id), eq(agentEvents.kind, "completed")))).toHaveLength(4);
  expect(await t.db.select().from(agentErrors)).toHaveLength(0);
});
