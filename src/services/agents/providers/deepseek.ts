import type { LlmProvider, LlmRequest, LlmResponse } from "@/domain/agents/types";
import { ChatCompletionSchema } from "./openai";
import { type Env, notConfigured, pickModel, postJson, readKey, readTimeoutMs } from "./shared";

// UNVERIFIED defaults: model ids change often. Override with DEEPSEEK_MODEL_STRONG / DEEPSEEK_MODEL_FAST.
export const DEFAULT_MODELS = { strong: "deepseek-v4-pro", fast: "deepseek-v4-flash" };

const ENDPOINT = "https://api.deepseek.com/chat/completions";

export function createDeepSeekProvider(env: Env, fetchImpl?: typeof fetch): LlmProvider {
  const apiKey = readKey(env, "DEEPSEEK_API_KEY");
  const timeoutMs = readTimeoutMs(env);
  return {
    id: "deepseek",
    isConfigured: () => apiKey !== null,
    async complete(req: LlmRequest): Promise<LlmResponse> {
      if (!apiKey) throw notConfigured("deepseek");
      const model = pickModel(env, "DEEPSEEK", DEFAULT_MODELS, req.tier);
      const data = await postJson({
        provider: "deepseek",
        url: ENDPOINT,
        headers: { authorization: `Bearer ${apiKey}` },
        body: {
          model,
          max_tokens: req.maxTokens,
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
        provider: "deepseek",
        model: data.model ?? model,
      };
    },
  };
}
