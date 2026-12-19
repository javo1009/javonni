import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { desc, eq } from "drizzle-orm";
import { adoptedRepos, adoptionRuns } from "@/db/schema";
import { ProviderHttpError, type ProviderId } from "@/domain/agents/types";
import { createTestDb, type TestDb } from "@/test/db";
import { makeActor } from "@/test/seed";
import { ForbiddenError, ValidationError, type Actor } from "../../types";
import { adoptTrendingRepo } from "../adoption";
import { createFakeProvider } from "../fake";
import { getOverview, runManualAdoption } from "../index";
import { createRouter } from "../router";
import type { RuntimeDeps } from "../runtime";
import { createDbStore } from "../store";

const BASE = new Date("2026-07-01T12:00:00Z");
const TOKEN = "ghp_INT_SECRET_TOKEN_0123456789abcdef";

function item(fullName: string, stars: number, extra: Record<string, unknown> = {}) {
  return {
    full_name: fullName,
    html_url: `https://github.com/${fullName}`,
    stargazers_count: stars,
    description: `Useful project ${fullName}`,
    language: "TypeScript",
    default_branch: "main",
    fork: false,
    archived: false,
    disabled: false,
    topics: [],
    ...extra,
  };
}

function stubFetch(opts: {
  items: unknown[];
  readmes?: Record<string, string>;
  searchStatus?: number;
  searchBody?: unknown;
  readmeDelayMs?: number;
}) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/search/repositories")) {
      return new Response(JSON.stringify(opts.searchBody ?? { items: opts.items }), {
        status: opts.searchStatus ?? 200,
      });
    }
    const m = /\/repos\/([^/]+\/[^/]+)\/readme$/.exec(url);
    if (m) {
      if (opts.readmeDelayMs) await new Promise((r) => setTimeout(r, opts.readmeDelayMs));
      const body = opts.readmes?.[m[1]] ?? "# Project\nDetailed README content for testing.";
      return new Response(body, { status: 200 });
    }
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
}

function makeDeps(t: TestDb, opts: { failProviders?: boolean; now?: () => Date } = {}): RuntimeDeps {
  const store = createDbStore(t.db);
  const providers = (["anthropic", "openai"] as ProviderId[]).map((id) =>
    createFakeProvider(id, {
      failWith: opts.failProviders
        ? new ProviderHttpError({ provider: id, status: 503, body: "provider unavailable" })
        : undefined,
    }),
  );
  return { store, router: createRouter({ providers, store }), now: opts.now };
}

let t: TestDb;
let admin: Actor;
let teacher: Actor;
let student: Actor;

beforeAll(async () => {
  t = await createTestDb();
  admin = await makeActor(t.db, "adopt-admin@x.test", "admin");
  teacher = await makeActor(t.db, "adopt-teacher@x.test", "teacher");
  student = await makeActor(t.db, "adopt-student@x.test", "student");
});

afterAll(() => t.drop());

describe("adoption v2 integration", () => {
  it("rejects non-admins from runManualAdoption", async () => {
    const deps = makeDeps(t);
    for (const who of [teacher, student]) {
      await expect(runManualAdoption(t.db, who, { deps })).rejects.toBeInstanceOf(ForbiddenError);
    }
    expect(await t.db.select().from(adoptionRuns)).toHaveLength(0);
  });

  it("records adopted, none-found, and already-adopted runs and exposes last 10 in getOverview", async () => {
    const t2 = await createTestDb();
    try {
      const a = await makeActor(t2.db, "hist@x.test", "admin");
      const deps = makeDeps(t2);

      // 1. Adopted
      const res1 = await runManualAdoption(t2.db, a, {
        deps,
        fetchImpl: stubFetch({ items: [item("acme/one", 120)] }),
        now: BASE,
        cooldownMs: 0,
      });
      expect(res1.status).toBe("adopted");
      expect(res1.repo?.fullName).toBe("acme/one");

      // 2. Already adopted
      const res2 = await runManualAdoption(t2.db, a, {
        deps,
        fetchImpl: stubFetch({ items: [item("acme/one", 120)] }),
        now: new Date(BASE.getTime() + 1_000),
        cooldownMs: 0,
      });
      expect(res2.status).toBe("already-adopted");

      // 3. None found
      const res3 = await runManualAdoption(t2.db, a, {
        deps,
        fetchImpl: stubFetch({ items: [] }),
        now: new Date(BASE.getTime() + 2_000),
        cooldownMs: 0,
      });
      expect(res3.status).toBe("none-found");

      // Add 9 more dry runs so total is 12; getOverview must cap at 10 newest.
      for (let i = 0; i < 9; i++) {
        await adoptTrendingRepo(deps, {
          dryRun: true,
          fetchImpl: stubFetch({ items: [] }),
          now: new Date(BASE.getTime() + (3 + i) * 1_000),
          trigger: "cron",
        });
      }

      const overview = await getOverview(t2.db, a, { env: { AGENTS_FAKE_PROVIDER: "1" } });
      expect(overview.adoptionRuns).toHaveLength(10);
      expect(overview.adopted.map((r) => r.fullName)).toEqual(["acme/one"]);
    } finally {
      await t2.drop();
    }
  });

  it("records GitHub 403 failures with redacted reason in adoption_runs", async () => {
    const t2 = await createTestDb();
    try {
      const a = await makeActor(t2.db, "gh403@x.test", "admin");
      const deps = makeDeps(t2);
      const fetchImpl = stubFetch({
        items: [],
        searchStatus: 403,
        searchBody: { message: `Repository blocked by proxy policy. leak=${TOKEN}` },
      });

      const err = await runManualAdoption(t2.db, a, {
        deps,
        fetchImpl,
        githubToken: TOKEN,
        now: BASE,
        cooldownMs: 0,
      }).catch((e) => e);

      expect(err).toBeInstanceOf(Error);
      expect(err.message).toContain("Repository blocked by proxy policy");
      expect(err.message).not.toContain(TOKEN);

      const [run] = await t2.db.select().from(adoptionRuns).orderBy(desc(adoptionRuns.startedAt));
      expect(run).toMatchObject({ trigger: "manual", status: "failed", triggeredBy: a.id });
      expect(run.errorMessage).toContain("Repository blocked by proxy policy");
      expect(run.errorMessage).not.toContain(TOKEN);
    } finally {
      await t2.drop();
    }
  });

  it("skips candidates whose README is too short and records the rejection", async () => {
    const t2 = await createTestDb();
    try {
      const a = await makeActor(t2.db, "short@x.test", "admin");
      const deps = makeDeps(t2);
      const fetchImpl = stubFetch({
        items: [item("acme/short", 300)],
        readmes: { "acme/short": "hi" },
      });

      const res = await runManualAdoption(t2.db, a, {
        deps,
        fetchImpl,
        now: BASE,
        cooldownMs: 0,
        policy: { minReadmeChars: 50 },
      });

      expect(res.status).toBe("none-found");
      expect(res.rejected?.some((r) => r.code === "readme-too-short")).toBe(true);
      expect(await t2.db.select().from(adoptedRepos)).toHaveLength(0);
      const [run] = await t2.db.select().from(adoptionRuns);
      expect(run.status).toBe("none-found");
      expect(run.errorMessage).toContain("README length");
    } finally {
      await t2.drop();
    }
  });

  it("records provider failure in adoption_runs and leaves adopted_repos empty", async () => {
    const t2 = await createTestDb();
    try {
      const a = await makeActor(t2.db, "llmfail@x.test", "admin");
      const deps = makeDeps(t2, { failProviders: true });
      const fetchImpl = stubFetch({ items: [item("acme/target", 100)] });

      await expect(
        runManualAdoption(t2.db, a, { deps, fetchImpl, now: BASE, cooldownMs: 0 }),
      ).rejects.toThrow(/No AI provider could answer/);

      expect(await t2.db.select().from(adoptedRepos)).toHaveLength(0);
      const [run] = await t2.db.select().from(adoptionRuns);
      expect(run).toMatchObject({
        status: "failed",
        repoFullName: "acme/target",
        trigger: "manual",
      });
    } finally {
      await t2.drop();
    }
  });

  it("enforces concurrent-run guard and cooldown via adoption_runs", async () => {
    const t2 = await createTestDb();
    try {
      const a = await makeActor(t2.db, "guard@x.test", "admin");
      const deps = makeDeps(t2);
      const slowFetch = stubFetch({ items: [item("acme/slow", 100)], readmeDelayMs: 250 });

      const [first, second] = await Promise.allSettled([
        runManualAdoption(t2.db, a, { deps, fetchImpl: slowFetch, now: BASE, cooldownMs: 600_000 }),
        runManualAdoption(t2.db, a, { deps, fetchImpl: slowFetch, now: BASE, cooldownMs: 600_000 }),
      ]);

      const fulfilled = [first, second].filter((r) => r.status === "fulfilled");
      const rejected = [first, second].filter((r) => r.status === "rejected");
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(ValidationError);

      // Inside cooldown (5 minutes later) -> rejected
      await expect(
        runManualAdoption(t2.db, a, {
          deps,
          fetchImpl: stubFetch({ items: [item("acme/next", 200)] }),
          now: new Date(BASE.getTime() + 5 * 60_000),
          cooldownMs: 600_000,
        }),
      ).rejects.toThrow(/wait/i);

      // After cooldown (11 minutes later) -> allowed
      const after = await runManualAdoption(t2.db, a, {
        deps,
        fetchImpl: stubFetch({ items: [item("acme/next", 200)] }),
        now: new Date(BASE.getTime() + 11 * 60_000),
        cooldownMs: 600_000,
      });
      expect(after.status).toBe("adopted");
      expect(after.repo?.fullName).toBe("acme/next");
      expect(await t2.db.select().from(adoptionRuns).where(eq(adoptionRuns.status, "adopted"))).toHaveLength(2);
    } finally {
      await t2.drop();
    }
  });
});
