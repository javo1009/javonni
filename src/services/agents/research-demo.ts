import type { ResearchReport } from "@/domain/agents/research";
import type { LlmProvider, LlmRequest } from "@/domain/agents/types";
import { estimateTokens } from "./providers/cli-common";

function demoReply(req: LlmRequest): string {
  const stage = req.researchStage;
  if (stage === "research") return "Offline demo. Extract a short passage from each supplied source.";
  if (stage === "technical") return "Offline demo. Check feasibility with a limited pilot.";
  if (stage === "quality") return "Offline demo. Compare each quote with the saved source before approval.";

  // The engine appends the serialized evidence to the first message. Never evaluate its contents.
  const data = req.messages[0].content.trimEnd().split("\n").at(-1)!;
  const sources: { sourceId: string; content: string }[] = JSON.parse(data);
  const report: ResearchReport = {
    summary:
      stage === "revision"
        ? "Offline demo revision. Review the source excerpts against the requested changes."
        : "Offline demo. These excerpts illustrate the evidence review workflow.",
    findings: sources.map(({ sourceId, content }) => ({
      sourceId,
      text: `Opening excerpt from ${sourceId}`,
      quote: Array.from(content).slice(0, 180).join("").trim(),
    })),
    risks: ["The offline provider extracts text without evaluating accuracy or feasibility."],
    recommendations: ["Check the excerpts against the full references and verify the acceptance criteria."],
  };
  return JSON.stringify(report);
}

/** No network, no CLI and no retention of requests across worker iterations. */
export function createResearchDemo(): LlmProvider {
  return {
    id: "openai",
    transport: "fake",
    isConfigured: () => true,
    async complete(req) {
      const text = JSON.stringify({
        reply: demoReply(req),
        academyAnswer: req.system.includes("Academy check.") ? "A" : undefined,
      });
      return {
        text,
        inputTokens: estimateTokens(req.messages.reduce((n, m) => n + m.content.length, req.system.length)),
        outputTokens: estimateTokens(text.length),
        provider: "openai",
        model: "offline-demo",
      };
    },
  };
}
