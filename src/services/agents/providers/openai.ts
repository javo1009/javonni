import * as z from "zod";
import type { LlmProvider, LlmRequest, LlmResponse } from "@/domain/agents/types";
import { type Env, notConfigured, pickModel, postJson, readKey, readTimeoutMs } from "./shared";

// UNVERIFIED defaults: model ids change often. Override with OPENAI_MODEL_STRONG / OPENAI_MODEL_FAST.
export const DEFAULT_MODELS = { strong: "gpt-5.4", fast: "gpt-5.4-mini" };

const ENDPOINT = "https://api.openai.com/v1/chat/completions";

export const ChatCompletionSchema = z.object({
  model: z.string().optional(),
  choices: z
    .array(z.object({ message: z.object({ content: z.string().nullable().optional() }) }))
    .min(1),
  usage: z
    .object({ prompt_tokens: z.number().optional(), completion_tokens: z.number().optional() })
    .optional(),
});

export function createOpenAiProvider(env: Env, fetchImpl?: typeof fetch): LlmProvider {
  const apiKey = readKey(env, "OPENAI_API_KEY");
  const timeoutMs = readTimeoutMs(env);
  return {
    id: "openai",
    transport: "api",
    isConfigured: () => apiKey !== null,
    async complete(req: LlmRequest): Promise<LlmResponse> {
      if (!apiKey) throw notConfigured("openai");
      const model = pickModel(env, "OPENAI", DEFAULT_MODELS, req.tier);
      const data = await postJson({
        provider: "openai",
        url: ENDPOINT,
        headers: { authorization: `Bearer ${apiKey}` },
        body: {
          model,
          // Newer OpenAI models reject `max_tokens`; `max_completion_tokens` is accepted.
          max_completion_tokens: req.maxTokens,
          messages: [
            { role: "system", content: req.system },
            ...req.messages.map((m) => ({ role: m.role, content: m.content })),
          ],
        },
        apiKey,
        fetchImpl,
        timeoutMs,
        schema: ChatCompletionSchema,
      });
      return {
        text: data.choices[0].message.content ?? "",
        inputTokens: data.usage?.prompt_tokens ?? 0,
        outputTokens: data.usage?.completion_tokens ?? 0,
        provider: "openai",
        model: data.model ?? model,
      };
    },
  };
}
