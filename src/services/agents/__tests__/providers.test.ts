import { afterEach, describe, expect, it, vi } from "vitest";
import { ProviderHttpError, type LlmRequest } from "@/domain/agents/types";
import { parseAgentReply } from "@/domain/agents/protocol";
import { createAnthropicProvider } from "../providers/anthropic";
import { createDeepSeekProvider } from "../providers/deepseek";
import { createProviders } from "../providers";
import { createOpenAiProvider } from "../providers/openai";
import { parseRetryAfter } from "../providers/shared";
import { createFakeProvider } from "../fake";

const KEY = "sk-secret-key-1234567890";
const req: LlmRequest = {
  tier: "strong",
  system: "You are a test.",
  messages: [{ role: "user", content: "hi" }],
  maxTokens: 321,
};

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });
}

type FetchMock = ReturnType<typeof vi.fn<typeof fetch>>;
const stub = (impl: () => Promise<Response>): FetchMock => vi.fn<typeof fetch>(impl);

function callOf(f: FetchMock) {
  const [url, init] = f.mock.calls[0];
  return {
    url: String(url),
    headers: init?.headers as Record<string, string>,
    body: JSON.parse(String(init?.body)),
    init,
  };
}

async function failureOf(p: Promise<unknown>): Promise<ProviderHttpError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(ProviderHttpError);
    return e as ProviderHttpError;
  }
  throw new Error("expected a rejection");
}

afterEach(() => vi.unstubAllGlobals());

describe("anthropic adapter", () => {
  it("sends the documented request and parses text + usage", async () => {
    const f = stub(async () =>
      jsonResponse({
        model: "claude-x",
        content: [
          { type: "text", text: "Hello " },
          { type: "tool_use" },
          { type: "text", text: "world" },
        ],
        usage: { input_tokens: 11, output_tokens: 7 },
      }),
    );
    const p = createAnthropicProvider({ ANTHROPIC_API_KEY: KEY }, f);
    const res = await p.complete(req);
    expect(res).toEqual({
      text: "Hello world",
      inputTokens: 11,
      outputTokens: 7,
      provider: "anthropic",
      model: "claude-x",
    });
    const c = callOf(f);
    expect(c.url).toBe("https://api.anthropic.com/v1/messages");
    expect(c.headers["x-api-key"]).toBe(KEY);
    expect(c.headers["anthropic-version"]).toBe("2023-06-01");
    expect(c.body).toEqual({
      model: "claude-sonnet-5-5",
      max_tokens: 321,
      system: "You are a test.",
      messages: [{ role: "user", content: "hi" }],
    });
    expect(c.init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("picks the model by tier and env override", async () => {
    const f = stub(async () => jsonResponse({ content: [{ type: "text", text: "x" }] }));
    const p = createAnthropicProvider({ ANTHROPIC_API_KEY: KEY, ANTHROPIC_MODEL_FAST: "my-fast" }, f);
    await p.complete({ ...req, tier: "fast" });
    await p.complete({ ...req, tier: "strong" });
    expect(JSON.parse(String(f.mock.calls[0][1]?.body)).model).toBe("my-fast");
    expect(JSON.parse(String(f.mock.calls[1][1]?.body)).model).toBe("claude-sonnet-5-5");
  });

  it("is not configured without a key and never calls fetch", async () => {
    const f = stub(async () => jsonResponse({}));
    const p = createAnthropicProvider({ ANTHROPIC_API_KEY: "  " }, f);
    expect(p.isConfigured()).toBe(false);
    const err = await failureOf(p.complete(req));
    expect(err.status).toBe(401);
    expect(f).not.toHaveBeenCalled();
  });

  it("maps a 400 credit-balance answer to ProviderHttpError and truncates the body", async () => {
    const long = "credit balance is too low " + "x".repeat(5000);
    const f = stub(async () => new Response(long, { status: 400 }));
    const err = await failureOf(createAnthropicProvider({ ANTHROPIC_API_KEY: KEY }, f).complete(req));
    expect(err.status).toBe(400);
    expect(err.provider).toBe("anthropic");
    expect(err.body.length).toBe(2000);
    expect(err.body).toContain("credit balance is too low");
  });
});

describe("openai adapter", () => {
  it("uses chat completions with Bearer auth and max_completion_tokens", async () => {
    const f = stub(async () =>
      jsonResponse({
        model: "gpt-x",
        choices: [{ message: { content: "pong" } }],
        usage: { prompt_tokens: 5, completion_tokens: 2 },
      }),
    );
    const res = await createOpenAiProvider({ OPENAI_API_KEY: KEY }, f).complete(req);
    expect(res).toMatchObject({ text: "pong", inputTokens: 5, outputTokens: 2, provider: "openai", model: "gpt-x" });
    const c = callOf(f);
    expect(c.url).toBe("https://api.openai.com/v1/chat/completions");
    expect(c.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(c.body.max_completion_tokens).toBe(321);
    expect(c.body.max_tokens).toBeUndefined();
    expect(c.body.model).toBe("gpt-5.4");
    expect(c.body.messages).toEqual([
      { role: "system", content: "You are a test." },
      { role: "user", content: "hi" },
    ]);
  });

  it("treats null content as empty text", async () => {
    const f = stub(async () => jsonResponse({ choices: [{ message: { content: null } }] }));
    const res = await createOpenAiProvider({ OPENAI_API_KEY: KEY }, f).complete(req);
    expect(res.text).toBe("");
    expect(res.inputTokens).toBe(0);
  });

  it("parses Retry-After seconds on a 429", async () => {
    const f = stub(
      async () =>
        new Response('{"error":{"code":"insufficient_quota"}}', {
          status: 429,
          headers: { "retry-after": "120" },
        }),
    );
    const err = await failureOf(createOpenAiProvider({ OPENAI_API_KEY: KEY }, f).complete(req));
    expect(err.status).toBe(429);
    expect(err.retryAfterMs).toBe(120_000);
    expect(err.body).toContain("insufficient_quota");
  });
});

describe("deepseek adapter", () => {
  it("posts to the DeepSeek endpoint with max_tokens", async () => {
    const f = stub(async () => jsonResponse({ choices: [{ message: { content: "ok" } }] }));
    const p = createDeepSeekProvider({ DEEPSEEK_API_KEY: KEY }, f);
    const res = await p.complete({ ...req, tier: "fast" });
    expect(res.provider).toBe("deepseek");
    const c = callOf(f);
    expect(c.url).toBe("https://api.deepseek.com/chat/completions");
    expect(c.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(c.body.max_tokens).toBe(321);
    expect(c.body.model).toBe("deepseek-v4-flash");
  });
});

describe("error mapping and secrecy", () => {
  const adapters = [
    ["anthropic", (f: typeof fetch) => createAnthropicProvider({ ANTHROPIC_API_KEY: KEY }, f)],
    ["openai", (f: typeof fetch) => createOpenAiProvider({ OPENAI_API_KEY: KEY }, f)],
    ["deepseek", (f: typeof fetch) => createDeepSeekProvider({ DEEPSEEK_API_KEY: KEY }, f)],
  ] as const;

  for (const [id, make] of adapters) {
    it(`${id}: a network error becomes status 0 and the key never leaks`, async () => {
      const f = stub(async () => {
        throw new TypeError(`fetch failed for header ${KEY}`);
      });
      const err = await failureOf(make(f).complete(req));
      expect(err.status).toBe(0);
      expect(err.message).not.toContain(KEY);
      expect(err.body).not.toContain(KEY);
      expect(JSON.stringify(err)).not.toContain(KEY);
    });

    it(`${id}: an error body that echoes the key is redacted`, async () => {
      const f = stub(async () => new Response(`Incorrect API key provided: ${KEY}`, { status: 401 }));
      const err = await failureOf(make(f).complete(req));
      expect(err.status).toBe(401);
      expect(err.body).not.toContain(KEY);
      expect(err.body).toContain("[redacted]");
    });

    it(`${id}: a timeout aborts the request and reports status 0`, async () => {
      const f = vi.fn<typeof fetch>(
        (_url, init) =>
          new Promise<Response>((_res, rej) => {
            init?.signal?.addEventListener("abort", () => rej(init.signal?.reason));
          }),
      );
      const timed = (() => {
        const env = { AGENTS_PROVIDER_TIMEOUT_MS: "20", ANTHROPIC_API_KEY: KEY, OPENAI_API_KEY: KEY, DEEPSEEK_API_KEY: KEY };
        return createProviders(env, f).find((p) => p.id === id)!;
      })();
      const err = await failureOf(timed.complete(req));
      expect(err.status).toBe(0);
      expect(err.body).toMatch(/Timeout/i);
    });

    it(`${id}: a 200 with a malformed body is a retryable 502`, async () => {
      const f = stub(async () => jsonResponse({ nothing: true }));
      const err = await failureOf(make(f).complete(req));
      expect(err.status).toBe(502);
    });

    it(`${id}: a 200 that is not JSON is a retryable 502`, async () => {
      const f = stub(async () => new Response("<html>gateway</html>", { status: 200 }));
      const err = await failureOf(make(f).complete(req));
      expect(err.status).toBe(502);
    });
  }

  it("uses the global fetch when none is injected (stubbed after creation)", async () => {
    const p = createOpenAiProvider({ OPENAI_API_KEY: KEY });
    const f = stub(async () => jsonResponse({ choices: [{ message: { content: "global" } }] }));
    vi.stubGlobal("fetch", f);
    expect((await p.complete(req)).text).toBe("global");
    expect(f).toHaveBeenCalledOnce();
  });
});

describe("parseRetryAfter", () => {
  it("handles seconds, dates and garbage", () => {
    expect(parseRetryAfter("30")).toBe(30_000);
    expect(parseRetryAfter("1.5")).toBe(1500);
    expect(parseRetryAfter(null)).toBeNull();
    expect(parseRetryAfter("soon")).toBeNull();
    const now = Date.parse("2026-01-01T00:00:00Z");
    expect(parseRetryAfter("Thu, 01 Jan 2026 00:01:00 GMT", now)).toBe(60_000);
    expect(parseRetryAfter("Wed, 31 Dec 2025 00:00:00 GMT", now)).toBe(0);
  });
});

describe("createProviders", () => {
  it("returns the three real adapters, configured by their keys", () => {
    const ps = createProviders({ ANTHROPIC_API_KEY: KEY });
    expect(ps.map((p) => p.id)).toEqual(["anthropic", "openai", "deepseek"]);
    expect(ps.map((p) => p.isConfigured())).toEqual([true, false, false]);
  });

  it("returns only fakes when AGENTS_FAKE_PROVIDER=1, without touching the network", async () => {
    const f = stub(async () => jsonResponse({}));
    vi.stubGlobal("fetch", f);
    const ps = createProviders({ AGENTS_FAKE_PROVIDER: "1", ANTHROPIC_API_KEY: KEY });
    expect(ps.map((p) => p.id)).toEqual(["anthropic", "openai", "deepseek"]);
    expect(ps.every((p) => p.isConfigured())).toBe(true);
    const res = await ps[0].complete(req);
    expect(res.model).toContain("fake");
    expect(f).not.toHaveBeenCalled();
  });
});

describe("fake provider", () => {
  it("answers valid protocol JSON that echoes the last user message and writes a memory", async () => {
    const p = createFakeProvider("openai");
    const res = await p.complete({ ...req, messages: [{ role: "user", content: "hello there" }] });
    const parsed = parseAgentReply(res.text);
    expect(parsed.reply).toContain("hello there");
    expect(parsed.delegate).toEqual([]);
    expect(parsed.memory).toHaveLength(1);
    expect(res.provider).toBe("openai");
    expect(p.calls).toBe(1);
  });

  it("delegates once via FAKE_DELEGATE, but not when child reports are present", async () => {
    const p = createFakeProvider("anthropic");
    const system = "intro\nFAKE_DELEGATE:Helper\nmore";
    const first = parseAgentReply((await p.complete({ ...req, system })).text);
    expect(first.delegate).toEqual([{ to: "Helper", task: expect.stringContaining("hi") }]);
    const synth = parseAgentReply(
      (
        await p.complete({
          ...req,
          system,
          messages: [{ role: "user", content: '<child_report name="Helper">\ndone\n</child_report>' }],
        })
      ).text,
    );
    expect(synth.delegate).toEqual([]);
    expect(synth.reply).toContain("done");
  });

  it("throws failWith (changeable) and counts the call", async () => {
    const err = new ProviderHttpError({ provider: "anthropic", status: 529, body: "overloaded" });
    const p = createFakeProvider("anthropic", { failWith: err });
    await expect(p.complete(req)).rejects.toBe(err);
    p.failWith = undefined;
    await expect(p.complete(req)).resolves.toBeTruthy();
    expect(p.calls).toBe(2);
  });

  it("supports a custom script", async () => {
    const p = createFakeProvider("deepseek", { script: () => "plain text" });
    expect((await p.complete(req)).text).toBe("plain text");
  });
});
