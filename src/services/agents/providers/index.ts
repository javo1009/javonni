import type { LlmProvider } from "@/domain/agents/types";
import { createFakeProvider } from "../fake";
import { createAnthropicProvider } from "./anthropic";
import { createDeepSeekProvider } from "./deepseek";
import { createOpenAiProvider } from "./openai";

/**
 * All providers for this environment. With AGENTS_FAKE_PROVIDER=1 only deterministic
 * fakes are returned (no network, no keys) so e2e/dev can run without credentials.
 */
export function createProviders(
  env: Record<string, string | undefined>,
  fetchImpl?: typeof fetch,
): LlmProvider[] {
  if (env.AGENTS_FAKE_PROVIDER === "1") {
    return [
      createFakeProvider("anthropic"),
      createFakeProvider("openai"),
      createFakeProvider("deepseek"),
    ];
  }
  return [
    createAnthropicProvider(env, fetchImpl),
    createOpenAiProvider(env, fetchImpl),
    createDeepSeekProvider(env, fetchImpl),
  ];
}
