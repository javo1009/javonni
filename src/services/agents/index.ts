import { alias } from "drizzle-orm/pg-core";
import { count, desc, eq, isNull, ne, sql } from "drizzle-orm";
import {
  adoptedRepos,
  adoptionRuns,
  agentMemories,
  agentMessages,
  agentProviderState,
  agents,
  auditLog,
  users,
} from "@/db/schema";
import * as failover from "@/domain/agents/failover";
import * as gamification from "@/domain/agents/gamification";
import { parseCooldownMsFromEnv } from "@/domain/agents/trending";
import {
  DEFAULT_LIMITS,
  PROVIDERS,
  type LlmProvider,
  type ProviderId,
  type TurnLimits,
} from "@/domain/agents/types";
import { assertAdmin } from "@/services/admin";
import { NotFoundError, ValidationError, type Actor, type Db } from "@/services/types";
import {
  adoptTrendingRepo,
  type AdoptionOptions,
  type AdoptionResult,
} from "./adoption";
import type {
  AdoptedRepoView,
  AdoptionRunView,
  AgentMemoryView,
  AgentsOverview,
  AgentView,
  ChatResult,
  MessageView,
  ProviderView,
} from "./api-types";
import { createProviders, usesCliTransport } from "./providers";
import { createRouter } from "./router";
import { runTurn, type RuntimeDeps, type RunTurnOptions } from "./runtime";
import { createDbStore } from "./store";

export { compactMemories, type CompactMemoriesOptions } from "./compaction";
export type { AgentCompactionOutcome, AdoptionRunView, CompactionReport } from "./api-types";

// Public, admin-only service API for the agent ecosystem. Every function authorizes
// the actor itself; nothing here is reachable by teachers or students.

type Env = Record<string, string | undefined>;

export const MAX_MESSAGE_CHARS = 4000;
const OVERVIEW_MESSAGES = 30;
const OVERVIEW_REPOS = 20;
const OVERVIEW_RUNS = 10;
const STALE_RUNNING_MS = 10 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Remembers which provider objects a RuntimeDeps was built from, so getOverview can show
// their live state (e.g. "needs login") instead of probing fresh, stateless instances.
const providersOf = new WeakMap<object, LlmProvider[]>();

// Turn wall-clock budget. API calls answer in seconds; a CLI call can take a minute or more,
// so a turn that may run through the CLI transport gets a longer default.
const DEFAULT_DEADLINE_MS = 50_000;
const CLI_DEADLINE_MS = 180_000;

function positiveInt(raw: string | undefined): number | null {
  const v = raw?.trim();
  if (!v || !/^\d+$/.test(v)) return null;
  const n = Number(v);
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
}

/** Wire the DB store, the providers selected by `env`, and the failover router. */
export function createRuntimeDeps(db: Db, env: Env = process.env): RuntimeDeps {
  const maxTotal = positiveInt(env.AGENTS_MAX_TOTAL);
  const store = createDbStore(db, maxTotal ?? undefined);
  const providers = createProviders(env);
  const router = createRouter({
    providers,
    store,
    order: failover.parseProviderOrder(env.AGENTS_PROVIDER_ORDER),
  });
  const limits: Partial<TurnLimits> = {};
  if (maxTotal !== null) limits.maxTotalAgents = maxTotal;
  limits.deadlineMs =
    positiveInt(env.AGENTS_DEADLINE_MS) ??
    (usesCliTransport(providers) ? CLI_DEADLINE_MS : DEFAULT_DEADLINE_MS);
  const deps: RuntimeDeps = { store, router, limits };
  providersOf.set(deps, providers);
  return deps;
}

/** One admin message to the Super Agent. The message text is never written to the audit log. */
export async function chat(
  db: Db,
  actor: Actor,
  message: string,
  deps?: RuntimeDeps,
  opts?: RunTurnOptions,
): Promise<ChatResult> {
  assertAdmin(actor);
  const text = (message ?? "").trim();
  if (text.length < 1 || text.length > MAX_MESSAGE_CHARS)
    throw new ValidationError(`Message must be 1 to ${MAX_MESSAGE_CHARS} characters.`);
  await db.insert(auditLog).values({
    actorId: actor.id,
    action: "agents.chat",
    entity: "agent",
    entityId: null,
    meta: { chars: text.length },
  });
  return runTurn(deps ?? createRuntimeDeps(db), text, opts);
}

const isDeps = (v: unknown): v is RuntimeDeps =>
  typeof v === "object" && v !== null && "store" in v && "router" in v;

export async function getOverview(
  db: Db,
  actor: Actor,
  deps?: RuntimeDeps | { env?: Env },
): Promise<AgentsOverview> {
  assertAdmin(actor);
  const env: Env = (!isDeps(deps) && deps?.env) || process.env;
  const limits: TurnLimits = { ...DEFAULT_LIMITS, ...(isDeps(deps) ? deps.limits : undefined) };
  const now = (isDeps(deps) && deps.now ? deps.now() : new Date());

  const store = isDeps(deps) ? deps.store : createDbStore(db);
  await store.ensureSuperAgent();

  const rows = await db
    .select()
    .from(agents)
    .where(ne(agents.status, "retired"))
    .orderBy(agents.depth, agents.createdAt, agents.name);

  const memCounts = await db
    .select({ agentId: agentMemories.agentId, n: count() })
    .from(agentMemories)
    .groupBy(agentMemories.agentId);
  const memoryCount = new Map(memCounts.map((r) => [r.agentId, r.n]));
  const childCount = new Map<string, number>();
  for (const r of rows)
    if (r.parentId) childCount.set(r.parentId, (childCount.get(r.parentId) ?? 0) + 1);

  const agentViews: AgentView[] = rows.map((r) => {
    const node = {
      id: r.id,
      parentId: r.parentId,
      name: r.name,
      role: r.role,
      preferredProvider: r.preferredProvider,
      level: r.level,
      xp: r.xp,
      depth: r.depth,
      status: r.status,
    };
    const p = gamification.progressInLevel(r.xp);
    return {
      ...node,
      xpIntoLevel: p.xpIntoLevel,
      xpForNextLevel: p.xpForNextLevel,
      slots: gamification.slotsFor(node, limits),
      children: childCount.get(r.id) ?? 0,
      memoryCount: memoryCount.get(r.id) ?? 0,
    };
  });

  const stateRows = await db.select().from(agentProviderState);
  const stored = new Map<ProviderId, (typeof stateRows)[number]>(stateRows.map((s) => [s.provider, s]));
  const live = new Map(
    ((isDeps(deps) ? providersOf.get(deps) : undefined) ?? createProviders(env)).map((p) => [p.id, p]),
  );
  // Ask each configured CLI whether it is logged in (cached ~30 s), so "Needs login" shows up
  // before the first failed call instead of only after it.
  await Promise.all(
    PROVIDERS.map((id) => {
      const p = live.get(id);
      return p?.isConfigured() ? (p.checkLogin?.() ?? null) : null;
    }),
  );
  const providers: ProviderView[] = PROVIDERS.map((id) => {
    const s = stored.get(id);
    const active = s && s.exhaustedUntil.getTime() > now.getTime();
    const provider = live.get(id);
    const configured = provider?.isConfigured() ?? false;
    return {
      id,
      transport: configured && provider ? provider.transport : null,
      configured,
      needsLogin: configured && provider?.needsLogin?.() === true,
      loginHint: configured ? (provider?.loginHint ?? null) : null,
      exhaustedUntil: active ? s.exhaustedUntil.toISOString() : null,
      reason: active ? s.reason : null,
    };
  });

  const from = alias(agents, "from_agent");
  const to = alias(agents, "to_agent");
  const msgRows = await db
    .select({
      id: agentMessages.id,
      fromName: from.name,
      toName: to.name,
      content: agentMessages.content,
      provider: agentMessages.provider,
      createdAt: agentMessages.createdAt,
    })
    .from(agentMessages)
    .leftJoin(from, eq(agentMessages.fromAgentId, from.id))
    .leftJoin(to, eq(agentMessages.toAgentId, to.id))
    .where(isNull(agentMessages.assignmentId))
    .orderBy(desc(agentMessages.createdAt), desc(agentMessages.id))
    .limit(OVERVIEW_MESSAGES);
  const recentMessages: MessageView[] = msgRows.map((m) => ({
    id: m.id,
    fromName: m.fromName,
    toName: m.toName,
    content: m.content,
    provider: m.provider,
    createdAt: m.createdAt.toISOString(),
  }));

  const repoRows = await db
    .select()
    .from(adoptedRepos)
    .orderBy(desc(adoptedRepos.adoptedAt), sql`${adoptedRepos.id} desc`)
    .limit(OVERVIEW_REPOS);
  const adopted: AdoptedRepoView[] = repoRows.map((r) => ({
    fullName: r.fullName,
    url: r.url,
    stars: r.stars,
    summary: r.summary,
    adoptedAt: r.adoptedAt.toISOString(),
  }));

  const runRows = await db
    .select()
    .from(adoptionRuns)
    .orderBy(desc(adoptionRuns.startedAt), desc(adoptionRuns.id))
    .limit(OVERVIEW_RUNS);
  const adoptionRunViews: AdoptionRunView[] = runRows.map((r) => ({
    id: r.id,
    startedAt: r.startedAt.toISOString(),
    finishedAt: r.finishedAt ? r.finishedAt.toISOString() : null,
    trigger: r.trigger,
    status: r.status,
    repoFullName: r.repoFullName,
    errorMessage: r.errorMessage,
    durationMs: r.durationMs,
    provider: r.provider,
  }));

  return {
    agents: agentViews,
    providers,
    recentMessages,
    adopted,
    adoptionRuns: adoptionRunViews,
  };
}

export type ManualAdoptionOptions = Omit<
  AdoptionOptions,
  "trigger" | "triggeredBy" | "runId" | "dryRun"
> & {
  deps?: RuntimeDeps;
  /** Override cooldown window in ms (defaults to env or 10 minutes). */
  cooldownMs?: number;
};

/**
 * Admin-only manual trending repo adoption with concurrency lock and cooldown enforced
 * in Postgres via the adoption_runs table.
 */
export async function runManualAdoption(
  db: Db,
  actor: Actor,
  opts: ManualAdoptionOptions = {},
): Promise<AdoptionResult> {
  assertAdmin(actor);
  const env = opts.env ?? process.env;
  const deps = opts.deps ?? createRuntimeDeps(db, env);
  const now = opts.now ?? deps.now?.() ?? new Date();
  const cooldownMs = opts.cooldownMs ?? parseCooldownMsFromEnv(env, opts.warn);

  const claimed = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('ascent.agents.adoption'))`);
    const recent = await tx
      .select()
      .from(adoptionRuns)
      .orderBy(desc(adoptionRuns.startedAt), desc(adoptionRuns.id))
      .limit(20);

    const active = recent.find(
      (r) =>
        r.status === "running" && now.getTime() - r.startedAt.getTime() < STALE_RUNNING_MS,
    );
    if (active) {
      throw new ValidationError("An adoption run is already in progress. Wait for it to finish.");
    }

    if (cooldownMs > 0) {
      const lastReal = recent.find((r) => r.status !== "dry-run" && r.status !== "running");
      if (lastReal) {
        const refMs = (lastReal.finishedAt ?? lastReal.startedAt).getTime();
        const elapsed = now.getTime() - refMs;
        if (elapsed < cooldownMs) {
          const waitSec = Math.max(1, Math.ceil((cooldownMs - elapsed) / 1000));
          const waitLabel =
            waitSec >= 60 ? `${Math.ceil(waitSec / 60)} minute(s)` : `${waitSec} second(s)`;
          throw new ValidationError(
            `Adoption ran recently. Please wait ${waitLabel} before running it again.`,
          );
        }
      }
    }

    const [userRow] = UUID_RE.test(actor.id)
      ? await tx.select({ id: users.id }).from(users).where(eq(users.id, actor.id))
      : [];
    const triggeredBy = userRow?.id ?? null;

    const [row] = await tx
      .insert(adoptionRuns)
      .values({
        startedAt: now,
        finishedAt: null,
        trigger: "manual",
        status: "running",
        durationMs: 0,
        triggeredBy,
      })
      .returning({ id: adoptionRuns.id });

    return { runId: row.id, triggeredBy };
  });

  return adoptTrendingRepo(deps, {
    ...opts,
    env,
    now,
    githubToken: opts.githubToken ?? env.GITHUB_TOKEN,
    trigger: "manual",
    triggeredBy: claimed.triggeredBy,
    runId: claimed.runId,
  });
}

export async function getAgentMemories(
  db: Db,
  actor: Actor,
  agentId: string,
  limit = 50,
): Promise<AgentMemoryView[]> {
  assertAdmin(actor);
  const store = createDbStore(db);
  // A malformed id would be a Postgres error, not "not found".
  const agent = UUID_RE.test(agentId) ? await store.getAgent(agentId) : null;
  if (!agent) throw new NotFoundError("Agent not found.");
  const safeLimit = Math.min(Math.max(Math.floor(limit) || 50, 1), 200);
  const items = await store.listMemories(agentId, safeLimit);
  return items.map((m) => ({
    kind: m.kind,
    content: m.content,
    importance: m.importance,
    source: m.source,
    compactedFrom: m.compactedFrom ?? null,
    createdAt: m.createdAt.toISOString(),
  }));
}
