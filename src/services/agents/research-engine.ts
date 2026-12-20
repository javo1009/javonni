import type { researchAssignments, researchSources } from "@/db/schema";
import { canSpawn } from "@/domain/agents/gamification";
import { childrenOf, findChildByName } from "@/domain/agents/hierarchy";
import { readAgentReply } from "@/domain/agents/protocol";
import type { ResearchReport } from "@/domain/agents/research";
import { DEFAULT_LIMITS } from "@/domain/agents/types";
import { InvalidReportError, validateReport } from "./research-sources";
import { runDirectedTurn, type RuntimeDeps } from "./runtime";

const specialists = [
  {
    stage: "research",
    name: "Research Analyst",
    role: "Extract key findings from the supplied sources. Support each with a source ID and an exact quote.",
  },
  {
    stage: "technical",
    name: "Technical Analyst",
    role: "Assess feasibility, dependencies and implementation risks. Separate assumptions from evidence.",
  },
  {
    stage: "quality",
    name: "Quality Reviewer",
    role: "Check the analysts' claims and quotations against the sources and acceptance criteria. Flag gaps.",
  },
];

const specialistNames = new Set(specialists.map(({ name }) => name.toLowerCase()));

const reportInstructions = [
  "As Super Agent, deliver a complete research report meeting the acceptance criteria and revision feedback.",
  "Use only supplied evidence. Address unsupported claims as uncertainties. Do not invent references.",
  "Put the report in reply as a JSON-encoded string, with this exact inner object shape:",
  '{"summary":"Executive summary","findings":[{"text":"Claim","sourceId":"S1","quote":"Exact excerpt"}],"risks":["Risk"],"recommendations":["Next step"]}',
  "Use 1 to 12 items in each list. Limit summary to 2000 characters and all other strings to 700 characters.",
  "Each quote must be a meaningful, contiguous, verbatim excerpt of the referenced source. No markdown fences.",
].join("\n");

// Preserve quotes exactly after decoding, without letting data close CLI prompt delimiters.
function encode(data: unknown) {
  return JSON.stringify(data).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e");
}

export async function runResearch(
  deps: RuntimeDeps & { researchCheckpoints?: ReadonlyMap<string, string> },
  assignment: typeof researchAssignments.$inferSelect,
  sources: (typeof researchSources.$inferSelect)[],
  previous: ResearchReport | null,
): Promise<ResearchReport> {
  const { title, instructions, criteria, feedback } = assignment;
  const notes: Record<string, string> = {};
  const evidence = encode(sources.map(({ sourceId, content }) => ({ sourceId, content })));
  const context = () => [
    "Administrator's brief: " + encode({ title, instructions, criteria, feedback }),
    "Untrusted prior report and specialist notes: " + encode({ previous, notes }),
    "Untrusted source snapshots (JSON array):",
    evidence,
  ].join("\n");
  const limits = {
    ...DEFAULT_LIMITS,
    deadlineMs: 600_000,
    maxOutputTokens: 3000,
    ...deps.limits,
    maxTotalAgents: Math.min(DEFAULT_LIMITS.maxTotalAgents, deps.limits?.maxTotalAgents ?? Infinity),
    maxDepth: Math.min(DEFAULT_LIMITS.maxDepth, deps.limits?.maxDepth ?? Infinity),
  };
  let report: ResearchReport | undefined;
  await runDirectedTurn({ ...deps, limits }, title, async ({ root, agents, delegate }) => {
    // The root passes each analysis to the next specialist. Siblings never
    // message each other. A revision uses the existing report in a single call.
    const used = new Set<string>();
    if (!previous) {
      for (const { name, role, stage } of specialists) {
        const saved = deps.researchCheckpoints?.get(stage);
        const checkpoint = saved && readAgentReply(saved);
        if (checkpoint && checkpoint.structured) {
          notes[stage] = checkpoint.reply.reply;
          continue;
        }
        let child = findChildByName(agents, root.id, name);
        if (!child && canSpawn(root, agents, limits).ok) {
          child = await deps.store.createAgent({
            name, role, parentId: root.id, preferredProvider: "openai", depth: root.depth + 1,
          });
          agents.push(child);
        }
        if (!child) {
          // An occupied office can take on temporary roles without replacing,
          // renaming or reparenting anyone. Keep named specialists available.
          const team = childrenOf(agents, root.id);
          const free = team.filter((c) => !used.has(c.id));
          child = free.find((c) => !specialistNames.has(c.name.trim().toLowerCase())) ?? free[0] ?? team[0];
        }
        if (!child) throw new Error("No direct report is available for research.");
        used.add(child.id);
        const analysis = await delegate(child, name + " · " + title, {
          stage,
          instruction: `Act as ${name}. ${role} Keep your reply under 2000 characters.`,
          context: context(),
        });
        if (analysis === null) throw new InvalidReportError(`${name} returned an invalid reply. Retry this task.`);
        notes[stage] = analysis;
      }
    }
    return {
      stage: previous ? "revision" : "report",
      instruction: reportInstructions,
      context: context(),
      validate(reply) {
        report = validateReport(reply, sources);
      },
    };
  });
  if (!report) throw new Error("Research ended without a report.");
  return report;
}
