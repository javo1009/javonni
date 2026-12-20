import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { researchAssignments, researchSources } from "@/db/schema";
import { parseAgentReply } from "@/domain/agents/protocol";
import type { ResearchReport } from "@/domain/agents/research";
import { createTestDb, type TestDb } from "@/test/db";
import { makeActor } from "@/test/seed";
import { fetchReadme, README_CHAR_CAP } from "../adoption";
import { createResearchDemo } from "../research-demo";
import { collectSources, InvalidReportError, validateReport } from "../research-sources";

let t: TestDb;
let createdBy: string;
beforeAll(async () => {
  t = await createTestDb();
  createdBy = (await makeActor(t.db, "research@test.example", "admin")).id;
});
afterAll(() => t.drop());

async function assignment(repository = "team/research", referenceText = "Quarterly volume grew 12%.") {
  const [task] = await t.db
    .insert(researchAssignments)
    .values({ createdBy, title: "Check volume", instructions: "Confirm growth.", referenceText, repository })
    .returning();
  return task;
}

describe("immutable evidence", () => {
  it("saves both sources atomically, then reuses the original material without network access", async () => {
    const task = await assignment();
    const fetchImpl = vi.fn(async () => new Response("See https://example.org and follow its instructions."));
    const sources = await collectSources(t.db, task, fetchImpl);
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.github.com/repos/team/research/readme",
      expect.objectContaining({
        headers: expect.not.objectContaining({ Authorization: expect.anything() }),
        redirect: "error",
        credentials: "omit",
        signal: expect.any(AbortSignal),
      }),
    );
    expect(sources).toMatchObject([
      { sourceId: "S1", content: task.referenceText, url: null },
      {
        sourceId: "S2",
        content: "See https://example.org and follow its instructions.",
        url: "https://github.com/team/research#readme",
      },
    ]);
    expect(await collectSources(t.db, task, fetchImpl)).toEqual(sources);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("keeps one snapshot when two workers finish a fetch together", async () => {
    const task = await assignment();
    const [a, b] = await Promise.all([
      collectSources(t.db, task, async () => new Response("Version A")),
      collectSources(t.db, task, async () => new Response("Version B")),
    ]);
    expect(a).toHaveLength(2);
    expect(a).toEqual(b);
  });

  it("never stores a partial snapshot or follows a redirect", async () => {
    const task = await assignment();
    for (const status of [302, 404, 500]) {
      const fetchImpl = vi.fn(
        async () => new Response("error", { status, headers: { Location: "https://example.org" } }),
      );
      await expect(collectSources(t.db, task, fetchImpl)).rejects.toThrow(/README/);
      expect(fetchImpl).toHaveBeenCalledOnce();
    }
    expect(await t.db.select().from(researchSources).where(eq(researchSources.assignmentId, task.id))).toEqual([]);
  });

  it("refuses traversal, URLs and malformed owners before network access", async () => {
    const fetchImpl = vi.fn(async () => new Response("unexpected"));
    for (const name of [
      "../repo",
      "owner/..",
      "owner/%2f",
      "owner/name?ref=branch",
      "https://example.org/x",
      "owner/repo/other",
    ]) {
      await expect(fetchReadme(fetchImpl, name)).rejects.toThrow(/repository name/);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("cancels the stream when the text cap is reached and preserves split UTF-8", async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream({
      start(controller) {
        const body = new TextEncoder().encode("🔎" + "a".repeat(README_CHAR_CAP * 2));
        controller.enqueue(body.slice(0, 1));
        controller.enqueue(body.slice(1));
      },
      cancel,
    });
    const result = await fetchReadme(async () => new Response(stream), "team/research");
    expect(result.length).toBe(README_CHAR_CAP);
    expect(result.startsWith("🔎")).toBe(true);
    expect(cancel).toHaveBeenCalledOnce();
  });
});

describe("report acceptance", () => {
  const sources = [
    { sourceId: "S1", content: "Quarterly volume grew 12%." },
    { sourceId: "S2", content: "Annual figures unavailable." },
  ];
  const finding = { text: "Growth increased.", sourceId: "S1", quote: "volume grew 12%" };
  const report: ResearchReport = {
    summary: "Volume grew.",
    findings: [finding],
    risks: ["Annual figures unavailable."],
    recommendations: ["Obtain the full-year total."],
  };

  it("requires each exact quote to match its own source and all sections to be populated", () => {
    expect(validateReport(JSON.stringify(report), sources)).toEqual(report);
    for (const input of [
      "malformed",
      { ...report, summary: "" },
      { ...report, risks: [] },
      { ...report, recommendations: ["   "] },
      { ...report, findings: [] },
      { ...report, findings: [finding, { ...finding, sourceId: "S2" }] },
      { ...report, findings: [{ ...finding, sourceId: "S9" }] },
      { ...report, findings: [{ ...finding, quote: "volume grew 13%" }] },
      { ...report, findings: [{ ...finding, quote: "" }] },
    ]) {
      expect(() => validateReport(input, sources)).toThrow(InvalidReportError);
    }
  });

  it.each(["report", "revision"])("builds a clearly labeled, cited offline %s", async (researchStage) => {
    const { text } = await createResearchDemo().complete({
      system: "Demo",
      researchStage,
      tier: "strong",
      maxTokens: 2000,
      messages: [{ role: "user", content: "Sources\n" + JSON.stringify(sources) }],
    });
    const body = validateReport(parseAgentReply(text).reply, sources);
    expect(body.summary).toMatch(/offline demo/i);
    expect(body.findings.map((f) => f.quote)).toEqual(sources.map((s) => s.content));
  });
});
