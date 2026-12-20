import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import { researchReports, researchUsage, researchWorker } from "@/db/schema";
import { readAgentReply } from "@/domain/agents/protocol";
import { type LlmProvider, ProviderHttpError } from "@/domain/agents/types";
import { ValidationError, type Db } from "@/services/types";
import { runResearch } from "./research-engine";
import { claimResearch, dailyPause, finishResearch, type Job, QueueStop, renewJob, reserveResearch } from "./research-queue";
import { collectSources } from "./research-sources";
import { createDbStore } from "./store";
import type { LlmRouter } from "./store-types";

const login = "Codex unavailable. Sign in with ChatGPT using codex login on the worker machine.";
type Status = "ready" | "running" | "offline" | "budget" | "stopped";

function failure(err: unknown) {
  if (err instanceof ValidationError || err instanceof QueueStop) return err.message;
  if (err instanceof ProviderHttpError) {
    if (err.status === 401) return login;
    if (err.status === 429) return "Codex usage limit reached. Retry when available.";
    if (err.status === 0 && err.body.includes("timed out")) return "Codex timed out. Retry this assignment.";
    return "Codex request failed. Check the local CLI and retry.";
  }
  return "Research could not finish. Check the worker and retry.";
}

export function createResearchWorker(db: Db, provider: LlmProvider) {
  if (provider.transport === "api") throw new Error("Research requires the logged-in Codex CLI.");
  const demo = provider.transport === "fake";
  const mode = demo ? "offline-demo" : "codex";
  const ready = demo ? "Offline demo enabled. No live model calls." : "Codex signed in with ChatGPT.";
  let rejectedLogin = false;

  async function heartbeat(status: Status, detail: string) {
    const state = { status, mode, detail, updatedAt: sql`now()` };
    await db.insert(researchWorker).values({ id: "local", ...state })
      .onConflictDoUpdate({ target: researchWorker.id, set: state });
  }

  function budgeted(job: Job): LlmRouter {
    return {
      async complete(_preferred, req) {
        const stage = req.researchStage;
        if (!stage) throw new Error("Missing research stage.");
        const id = await reserveResearch(db, job, mode, stage);
        const reservation = and(eq(researchUsage.id, id), eq(researchUsage.status, "reserved"));
        try {
          const res = await provider.complete(req);
          const [saved] = await db.update(researchUsage).set({
            status: "success", model: res.model, estimated: demo || !!res.estimated,
            inputTokens: res.inputTokens, outputTokens: res.outputTokens,
            // Reports have their own validated, versioned storage. Never replay invalid drafts.
            response: stage === "report" || stage === "revision" || !readAgentReply(res.text).structured ? null : res.text,
          }).where(reservation).returning({ id: researchUsage.id });
          if (!saved) throw new QueueStop("cancelled", "Attempt expired.");
          return { ...res, failedOver: [] };
        } catch (err) {
          await db.update(researchUsage).set({ status: "failed" }).where(reservation);
          throw err;
        }
      },
    };
  }

  async function processJob(job: Job) {
    const { assignment } = job;
    const pulse = async () => {
      if (await renewJob(db, job)) await heartbeat("running", ready);
    };
    const timer = setInterval(() => {
      void pulse().catch(() => console.warn("Research worker could not refresh its lease."));
    }, 10_000);
    try {
      await heartbeat("running", ready);
      const sources = await collectSources(db, assignment);
      const [last] = await db.select().from(researchReports)
        .where(eq(researchReports.assignmentId, assignment.id)).orderBy(desc(researchReports.createdAt)).limit(1);
      const saved = await db.select({ stage: researchUsage.stage, response: researchUsage.response }).from(researchUsage)
        .where(and(eq(researchUsage.assignmentId, assignment.id), eq(researchUsage.provider, mode),
          eq(researchUsage.status, "success"), isNotNull(researchUsage.response))).orderBy(researchUsage.createdAt);
      const report = await runResearch({
        store: createDbStore(db, 25, assignment.id), router: budgeted(job),
        researchCheckpoints: new Map(saved.map((s) => [s.stage, s.response!])),
      }, assignment, sources, last?.body ?? null);
      return await finishResearch(db, job, { report }) ? "review" : "cancelled";
    } catch (err) {
      const offline = err instanceof ProviderHttpError && err.status === 401;
      const budget = err instanceof QueueStop && err.reason === "budget";
      const error = failure(err);
      if (!await finishResearch(db, job, { error, outcome: offline || budget ? "paused" : "failed" })) return "cancelled";
      if (offline) {
        rejectedLogin = true;
        return "offline";
      }
      return budget ? "budget" : "failed";
    } finally {
      clearInterval(timer);
    }
  }

  async function tick() {
    const authenticated = demo || (provider.isConfigured() && await provider.checkLogin?.().catch(() => false) === true);
    // If exec rejected a locally valid session, wait for a fresh login or worker restart.
    // Never spend the entire budget repeatedly trying the same rejected credentials.
    if (!authenticated) rejectedLogin = false;
    const job = await claimResearch(db, authenticated && !rejectedLogin);
    if (job === "busy") return job;
    const result = typeof job === "string" ? job : await processJob(job);
    if (result === "offline") await heartbeat("offline", login);
    else if (result === "budget") await heartbeat("budget", dailyPause);
    else await heartbeat("ready", ready);
    return result;
  }

  return { tick, stop: () => heartbeat("stopped", "Worker stopped.") };
}
