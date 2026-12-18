import * as z from "zod";
import type { LlmProvider, LlmRequest, LlmResponse } from "@/domain/agents/types";
import { type Env, notConfigured, pickModel, postJson, readKey, readTimeoutMs } from "./shared";

// UNVERIFIED defaults: model ids change often. Override with ANTHROPIC_MODEL_STRONG / ANTHROPIC_MODEL_FAST.
export const DEFAULT_MODELS = { strong: "claude-sonnet-5-5", fast: "claude-haiku-5-5" };

const ENDPOINT = "https://api.anthropic.com/v1/messages";

const ResponseSchema = z.object({
  model: z.string().optional(),
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
  usage: z
    .object({ input_tokens: z.number().optional(), output_tokens: z.number().optional() })
    .optional(),
});

export function createAnthropicProvider(env: Env, fetchImpl?: typeof fetch): LlmProvider {
  const apiKey = readKey(env, "ANTHROPIC_API_KEY");
  const timeoutMs = readTimeoutMs(env);
  return {
    id: "anthropic",
    transport: "api",
    isConfigured: () => apiKey !== null,
    async complete(req: LlmRequest): Promise<LlmResponse> {
      if (!apiKey) throw notConfigured("anthropic");
      const model = pickModel(env, "ANTHROPIC", DEFAULT_MODELS, req.tier);
      const data = await postJson({
        provider: "anthropic",
        url: ENDPOINT,
        headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
        body: {
          model,
          max_tokens: req.maxTokens,
          system: req.system,
          messages: req.messages.map((m) => ({ role: m.role, content: m.content })),
        },
        apiKey,
        fetchImpl,
        timeoutMs,
        schema: ResponseSchema,
      });
      const text = data.content
        .filter((b) => b.type === "text" && typeof b.text === "string")
        .map((b) => b.text)
        .join("");
      return {
        text,
        inputTokens: data.usage?.input_tokens ?? 0,
        outputTokens: data.usage?.output_tokens ?? 0,
        provider: "anthropic",
        model: data.model ?? model,
      };
    },
  };
}
