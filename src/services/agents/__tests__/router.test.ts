import { describe, expect, it } from "vitest";
import {
  ProviderHttpError,
  type LlmProvider,
  type LlmRequest,
  type ProviderId,
} from "@/domain/agents/types";
import { createFakeProvider } from "../fake";
import { createRouter } from "../router";
import { AllProvidersFailedError } from "../store-types";
import { createMemoryStore } from "./memory-store";

const req: LlmRequest = {
  tier: "strong",
  system: "sys",
  messages: [{ role: "user", content: "hello" }],
  maxTokens: 100,
};
const err = (provider: ProviderId, status: number, body: string, retryAfterMs?: number) =>
  new ProviderHttpError({ provider, status, body, retryAfterMs });
const HOUR = 60 * 60 * 1000;

function setup(opts: {
  anthropic?: ProviderHttpError;
  openai?: ProviderHttpError;
  deepseek?: ProviderHttpError;
  clock?: { t: number };
}) {
  const clock = opts.clock ?? { t: Date.parse("2026-06-01T12:00:00Z") };
  const store = createMemoryStore();
  const a = createFakeProvider("anthropic", { failWith: opts.anthropic });
  const o = createFakeProvider("openai", { failWith: opts.openai });
  const d = createFakeProvider("deepseek", { failWith: opts.deepseek });
  const router = createRouter({ providers: [a, o, d], store, now: () => new Date(clock.t) });
  return { clock, store, a, o, d, router };
}

describe("router failover", () => {
  const exhaustedCases: [string, ProviderHttpError][] = [
    ["429 spend cap", err("anthropic", 429, '{"error":{"type":"rate_limit_error","message":"You have reached your workspace spend limit"}}')],
    ["429 usage limit", err("anthropic", 429, "organization_usage_limit_exceeded")],
    ["400 credit balance too low", err("anthropic", 400, '{"error":{"message":"Your credit balance is too low to access the Anthropic API"}}')],
    ["402 payment required", err("anthropic", 402, "payment required")],
  ];

  for (const [label, failure] of exhaustedCases) {
    it(`Claude exhausted (${label}) -> OpenAI answers and the cooldown is persisted`, async () => {
      const { router, store, a, o, d, clock } = setup({ anthropic: failure });
      const res = await router.complete("anthropic", req);
      expect(res.provider).toBe("openai");
      expect(res.failedOver).toEqual(["anthropic"]);
      expect(a.calls).toBe(1);
      expect(o.calls).toBe(1);
      expect(d.calls).toBe(0);
      const state = store.providerStates.anthropic;
      expect(state).toBeDefined();
      expect(state!.exhaustedUntil.getTime()).toBe(clock.t + HOUR);
      expect(state!.reason).toContain(String(failure.status));
    });
  }

  it("skips a provider in cooldown without calling it on the next request", async () => {
    const { router, a, o } = setup({
      anthropic: err("anthropic", 429, "insufficient_quota"),
    });
    await router.complete("anthropic", req);
    expect(a.calls).toBe(1);
    const second = await router.complete("anthropic", req);
    expect(second.provider).toBe("openai");
    expect(second.failedOver).toEqual(["anthropic"]);
    expect(a.calls).toBe(1); // not even tried
    expect(o.calls).toBe(2);
  });

  it("a cooldown persisted by another process (store only) is honoured", async () => {
    const { router, store, a } = setup({});
    await store.markProviderExhausted("anthropic", new Date(Date.parse("2026-06-01T13:00:00Z")), "seeded");
    const res = await router.complete("anthropic", req);
    expect(res.provider).toBe("openai");
    expect(a.calls).toBe(0);
  });

  it("uses Retry-After when it is longer than the default cooldown", async () => {
    const { router, store, clock } = setup({
      anthropic: err("anthropic", 429, "spend limit reached", 5 * HOUR),
    });
    await router.complete("anthropic", req);
    expect(store.providerStates.anthropic!.exhaustedUntil.getTime()).toBe(clock.t + 5 * HOUR);
  });

  it("after the cooldown expires Claude is tried again and the state is cleared", async () => {
    const { router, store, a, clock } = setup({
      anthropic: err("anthropic", 429, "insufficient_quota"),
    });
    await router.complete("anthropic", req);
    expect(store.providerStates.anthropic).toBeDefined();
    a.failWith = undefined; // credit topped up
    clock.t += HOUR + 1000;
    const res = await router.complete("anthropic", req);
    expect(res.provider).toBe("anthropic");
    expect(res.failedOver).toEqual([]);
    expect(store.providerStates.anthropic).toBeUndefined();
  });

  it("Claude exhausted and OpenAI exhausted -> DeepSeek is the last resort", async () => {
    const { router, store, d } = setup({
      anthropic: err("anthropic", 402, "no credit"),
      openai: err("openai", 429, '{"error":{"code":"insufficient_quota"}}'),
    });
    const res = await router.complete("anthropic", req);
    expect(res.provider).toBe("deepseek");
    expect(res.failedOver).toEqual(["anthropic", "openai"]);
    expect(d.calls).toBe(1);
    expect(Object.keys(store.providerStates).sort()).toEqual(["anthropic", "openai"]);
  });

  it("a transient failure (529 / plain 429 / network) fails over without persisting a cooldown", async () => {
    for (const failure of [err("anthropic", 529, "overloaded"), err("anthropic", 429, "slow down"), err("anthropic", 0, "network error")]) {
      const { router, store, o } = setup({ anthropic: failure });
      const res = await router.complete("anthropic", req);
      expect(res.provider).toBe("openai");
      expect(store.providerStates.anthropic).toBeUndefined();
      expect(o.calls).toBe(1);
    }
  });

  it("a fatal failure (401) fails over but does not persist a cooldown", async () => {
    const { router, store } = setup({ anthropic: err("anthropic", 401, "invalid x-api-key") });
    const res = await router.complete("anthropic", req);
    expect(res.provider).toBe("openai");
    expect(store.providerStates.anthropic).toBeUndefined();
  });

  it("respects the preferred provider and the configured order", async () => {
    const store = createMemoryStore();
    const a = createFakeProvider("anthropic");
    const o = createFakeProvider("openai", { failWith: err("openai", 500, "boom") });
    const d = createFakeProvider("deepseek");
    const router = createRouter({ providers: [a, o, d], store, order: ["deepseek", "openai", "anthropic"] });
    const res = await router.complete("openai", req);
    // chain: openai (fails) -> deepseek -> anthropic
    expect(res.provider).toBe("deepseek");
    expect(res.failedOver).toEqual(["openai"]);
    expect(a.calls).toBe(0);
  });

  it("all providers failing throws AllProvidersFailedError with every attempt and no secrets", async () => {
    const { router } = setup({
      anthropic: err("anthropic", 402, "no credit"),
      openai: err("openai", 503, "unavailable"),
      deepseek: err("deepseek", 401, "bad key sk-leaked"),
    });
    const e = await router.complete("anthropic", req).catch((x) => x);
    expect(e).toBeInstanceOf(AllProvidersFailedError);
    expect(e.attempts.map((a: { provider: string }) => a.provider)).toEqual(["anthropic", "openai", "deepseek"]);
    expect(e.message).toContain("anthropic: exhausted (HTTP 402)");
    expect(e.message).toContain("openai: retry (HTTP 503)");
    expect(e.message).toContain("deepseek: fatal (HTTP 401)");
    expect(e.message).not.toContain("sk-leaked"); // provider bodies are not echoed
  });

  it("skips unconfigured providers silently", async () => {
    const store = createMemoryStore();
    const off: LlmProvider = { id: "anthropic", isConfigured: () => false, complete: async () => { throw new Error("must not be called"); } };
    const o = createFakeProvider("openai");
    const router = createRouter({ providers: [off, o], store });
    const res = await router.complete("anthropic", req);
    expect(res.provider).toBe("openai");
    expect(res.failedOver).toEqual([]);
  });

  it("nothing configured -> AllProvidersFailedError with the 'add an API key' message", async () => {
    const router = createRouter({ providers: [], store: createMemoryStore() });
    const e = await router.complete("anthropic", req).catch((x) => x);
    expect(e).toBeInstanceOf(AllProvidersFailedError);
    expect(e.attempts).toEqual([]);
    expect(e.message).toMatch(/No AI provider is configured/);
  });

  it("everything cooling down -> error lists the cooldowns and nobody is called", async () => {
    const { router, store, a, o, d } = setup({});
    const until = new Date(Date.parse("2026-06-01T20:00:00Z"));
    for (const id of ["anthropic", "openai", "deepseek"] as const) await store.markProviderExhausted(id, until, "x");
    const e = await router.complete("anthropic", req).catch((x) => x);
    expect(e).toBeInstanceOf(AllProvidersFailedError);
    expect(e.message).toContain("cooling down");
    expect(a.calls + o.calls + d.calls).toBe(0);
  });

  it("treats an unknown (non-HTTP) error as retry with a truncated message", async () => {
    const store = createMemoryStore();
    const boom: LlmProvider = {
      id: "anthropic",
      isConfigured: () => true,
      complete: async () => { throw new Error("kaboom " + "z".repeat(1000)); },
    };
    const o = createFakeProvider("openai");
    const router = createRouter({ providers: [boom, o], store });
    const res = await router.complete("anthropic", req);
    expect(res.provider).toBe("openai");
    expect(store.providerStates.anthropic).toBeUndefined();

    const only = createRouter({ providers: [boom], store });
    const e = await only.complete("anthropic", req).catch((x) => x);
    expect(e).toBeInstanceOf(AllProvidersFailedError);
    expect(e.attempts[0].outcome.length).toBeLessThan(260);
  });

  it("a broken state store does not break answering", async () => {
    const o = createFakeProvider("openai");
    const a = createFakeProvider("anthropic", { failWith: err("anthropic", 402, "no credit") });
    const store = {
      getProviderStates: async () => { throw new Error("db down"); },
      markProviderExhausted: async () => { throw new Error("db down"); },
      clearProviderState: async () => { throw new Error("db down"); },
    };
    const res = await createRouter({ providers: [a, o], store }).complete("anthropic", req);
    expect(res.provider).toBe("openai");
  });
});
