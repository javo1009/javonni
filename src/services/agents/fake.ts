import type {
  LlmProvider,
  LlmRequest,
  LlmResponse,
  ProviderHttpError,
  ProviderId,
} from "@/domain/agents/types";

// Deterministic provider for tests, e2e and key-less local development
// (AGENTS_FAKE_PROVIDER=1). It never touches the network.

export type FakeProvider = LlmProvider & {
  /** Number of complete() calls received (including ones that threw). */
  readonly calls: number;
  /** Every request received, in order. */
  readonly requests: LlmRequest[];
  /** When set, complete() throws it. Can be changed between calls. */
  failWith: ProviderHttpError | undefined;
};

// Script fixtures can set this in an agent role. Ignore markers inside memory and quizzes.
const DELEGATE_MARKER = /FAKE_DELEGATE:(\S+)/;

/**
 * Default script: valid AgentReply JSON that echoes the last user message and writes one
 * memory. If the system prompt contains `FAKE_DELEGATE:<child>` (e.g. in the agent's role) it delegates once to that
 * child; it does not delegate again when the user message already contains child reports.
 */
export function defaultFakeScript(req: LlmRequest): string {
  const lastUser = [...req.messages].reverse().find((m) => m.role === "user")?.content ?? "";
  const echo = lastUser.replace(/\s+/g, " ").trim().slice(0, 300);
  const delegateTo = DELEGATE_MARKER.exec(req.system.split("<memory>", 1)[0])?.[1]?.trim();
  const isSynthesis = lastUser.includes("<child_report");
  // Let an admin try a real, bounded delegation in the offline demo.
  const recruit = req.tier === "strong" && !isSynthesis
    ? /^\/spawn +([\p{L}][\p{L}\p{N} -]{0,59})$/u.exec(lastUser.trim())?.[1]
    : undefined;
  const reports = [...lastUser.matchAll(/<child_report name="[^"]*">\n?([\s\S]*?)\n?<\/child_report>/g)].map((m) =>
    m[1].replace(/\s+/g, " ").trim().slice(0, 300),
  );
  return JSON.stringify({
    reply: isSynthesis ? `Fake synthesis: ${reports.join(" | ")}` : `Fake reply: ${echo || "(empty)"}`,
    delegate:
      delegateTo && !isSynthesis
        ? [{ to: delegateTo, task: `Please help with: ${echo || "the request"}` }]
        : [],
    spawn: recruit
      ? [{ name: recruit, role: `Demo specialist in the ${recruit} role.`, task: `Report for duty as ${recruit}.` }]
      : [],
    academyAnswer: req.system.includes("Academy check.") ? "A" : undefined,
    memory: [{ kind: "episode", content: `Handled: ${echo || "(empty)"}`.slice(0, 400), importance: 2 }],
  });
}

export function createFakeProvider(
  id: ProviderId,
  opts: { failWith?: ProviderHttpError; script?: (req: LlmRequest) => string } = {},
): FakeProvider {
  const script = opts.script ?? defaultFakeScript;
  const requests: LlmRequest[] = [];
  const provider: FakeProvider = {
    id,
    transport: "fake",
    failWith: opts.failWith,
    get calls() {
      return requests.length;
    },
    requests,
    isConfigured: () => true,
    async complete(req: LlmRequest): Promise<LlmResponse> {
      requests.push(req);
      if (provider.failWith) throw provider.failWith;
      const text = script(req);
      return {
        text,
        inputTokens: Math.ceil((req.system.length + req.messages.reduce((n, m) => n + m.content.length, 0)) / 4),
        outputTokens: Math.ceil(text.length / 4),
        provider: id,
        model: `fake-${id}-${req.tier}`,
      };
    },
  };
  return provider;
}
