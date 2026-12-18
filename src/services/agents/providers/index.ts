import type { LlmProvider } from "@/domain/agents/types";
import { createFakeProvider } from "../fake";
import { createAnthropicProvider } from "./anthropic";
import { createClaudeCliProvider, type CliDeps } from "./claude-cli";
import { createCodexCliProvider } from "./codex-cli";
import { createOpenAiProvider } from "./openai";

export type { CliDeps } from "./claude-cli";

function hasKey(env: Record<string, string | undefined>, name: string): boolean {
  return Boolean(env[name]?.trim());
}

/**
 * All providers for this environment, one per provider id (anthropic, openai).
 *
 * Transport per provider:
 *  - AGENTS_FAKE_PROVIDER=1: only deterministic fakes (no network, no CLI).
 *  - API key present (ANTHROPIC_API_KEY / OPENAI_API_KEY): the HTTP API adapter.
 *  - anthropic without a key: the `claude` CLI, but ONLY when AGENTS_USE_CLAUDE_CLI=1 (opt-in).
 *  - openai without a key: the `codex` CLI (configured only when the binary is found).
 *  - otherwise the API adapter, which reports itself as not configured.
 * A CLI adapter whose binary is missing is returned too (isConfigured() === false) so diagnostics
 * can say "not installed"; the router skips unconfigured providers.
 */
export function createProviders(
  env: Record<string, string | undefined>,
  fetchImpl?: typeof fetch,
  cliDeps?: CliDeps,
): LlmProvider[] {
  if (env.AGENTS_FAKE_PROVIDER === "1") {
    return [createFakeProvider("anthropic"), createFakeProvider("openai")];
  }
  const anthropic =
    !hasKey(env, "ANTHROPIC_API_KEY") && env.AGENTS_USE_CLAUDE_CLI === "1"
      ? createClaudeCliProvider(env, cliDeps)
      : createAnthropicProvider(env, fetchImpl);
  const openai = hasKey(env, "OPENAI_API_KEY")
    ? createOpenAiProvider(env, fetchImpl)
    : createCodexCliProvider(env, cliDeps);
  return [anthropic, openai];
}

/** True when at least one usable provider talks through a CLI (CLI calls are slow: longer turn deadline). */
export function usesCliTransport(providers: LlmProvider[]): boolean {
  return providers.some((p) => p.transport === "cli" && p.isConfigured());
}
