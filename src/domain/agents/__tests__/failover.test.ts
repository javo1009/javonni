import { describe, expect, it } from "vitest";
import {
  DEFAULT_ORDER,
  classifyError,
  cooldownUntil,
  isAvailable,
  parseProviderOrder,
  resolveChain,
} from "../failover";

describe("parseProviderOrder", () => {
  it("falls back to the default order", () => {
    expect(parseProviderOrder(undefined)).toEqual(DEFAULT_ORDER);
    expect(parseProviderOrder("")).toEqual(DEFAULT_ORDER);
  });
  it("is case-insensitive and tolerant of whitespace", () => {
    expect(parseProviderOrder(" DeepSeek , OpenAI ")).toEqual(["deepseek", "openai", "anthropic"]);
  });
  it("drops invalid entries and duplicates, appends missing ones", () => {
    expect(parseProviderOrder("openai,gemini,openai,,x")).toEqual(["openai", "anthropic", "deepseek"]);
  });
  it("does not mutate DEFAULT_ORDER", () => {
    parseProviderOrder("deepseek");
    expect(DEFAULT_ORDER).toEqual(["anthropic", "openai", "deepseek"]);
  });
});

describe("resolveChain", () => {
  it("puts the preferred provider first", () => {
    expect(resolveChain("openai", DEFAULT_ORDER)).toEqual(["openai", "anthropic", "deepseek"]);
    expect(resolveChain("anthropic", DEFAULT_ORDER)).toEqual(["anthropic", "openai", "deepseek"]);
  });
  it("respects a custom order and never duplicates", () => {
    expect(resolveChain("deepseek", ["openai", "deepseek", "anthropic"])).toEqual([
      "deepseek",
      "openai",
      "anthropic",
    ]);
  });
});

describe("classifyError", () => {
  it("network errors and timeouts are retry", () => {
    expect(classifyError("anthropic", 0, "")).toBe("retry");
    expect(classifyError("openai", 0, "fetch failed")).toBe("retry");
  });

  it("5xx (including 529 overloaded) is retry for every provider", () => {
    for (const p of ["anthropic", "openai", "deepseek"] as const) {
      for (const s of [500, 502, 503, 504, 529]) expect(classifyError(p, s, "overloaded")).toBe("retry");
    }
  });

  it("401/403 are fatal", () => {
    for (const p of ["anthropic", "openai", "deepseek"] as const) {
      expect(classifyError(p, 401, "invalid x-api-key")).toBe("fatal");
      expect(classifyError(p, 403, "forbidden")).toBe("fatal");
    }
  });

  it("402 is exhausted (DeepSeek insufficient balance)", () => {
    expect(classifyError("deepseek", 402, '{"error":{"message":"Insufficient Balance"}}')).toBe("exhausted");
    expect(classifyError("openai", 402, "")).toBe("exhausted");
  });

  describe("Anthropic", () => {
    it("429 spend cap is exhausted", () => {
      const body =
        '{"type":"error","error":{"type":"rate_limit_error","message":"You have reached your specified workspace API usage limits. You will regain access on 2026-01-01 at 00:00 UTC."}}';
      expect(classifyError("anthropic", 429, body)).toBe("exhausted");
    });
    it("429 explicit spend limit wording is exhausted", () => {
      expect(classifyError("anthropic", 429, "Workspace spend limit reached")).toBe("exhausted");
    });
    it("429 throughput limit is retry", () => {
      const body =
        '{"type":"error","error":{"type":"rate_limit_error","message":"This request would exceed the rate limit for your organization (abc) of 30,000 input tokens per minute."}}';
      expect(classifyError("anthropic", 429, body)).toBe("retry");
    });
    it("400 credit balance too low is exhausted", () => {
      const body =
        '{"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing."}}';
      expect(classifyError("anthropic", 400, body)).toBe("exhausted");
    });
    it("other 400 is fatal", () => {
      expect(classifyError("anthropic", 400, '{"error":{"message":"max_tokens: required"}}')).toBe("fatal");
    });
    it("529 overloaded is retry", () => {
      expect(classifyError("anthropic", 529, '{"error":{"type":"overloaded_error"}}')).toBe("retry");
    });
    it("404 / 422 are fatal", () => {
      expect(classifyError("anthropic", 404, "model not found")).toBe("fatal");
      expect(classifyError("anthropic", 422, "bad")).toBe("fatal");
    });
  });

  describe("OpenAI", () => {
    it("429 insufficient_quota is exhausted", () => {
      const body =
        '{"error":{"message":"You exceeded your current quota, please check your plan and billing details.","type":"insufficient_quota","code":"insufficient_quota"}}';
      expect(classifyError("openai", 429, body)).toBe("exhausted");
    });
    it("429 rate_limit_exceeded is retry", () => {
      const body =
        '{"error":{"message":"Rate limit reached for gpt in organization org-x on tokens per min (TPM): Limit 30000.","type":"tokens","code":"rate_limit_exceeded"}}';
      expect(classifyError("openai", 429, body)).toBe("retry");
    });
    it("429 project spend limit is exhausted", () => {
      expect(classifyError("openai", 429, '{"error":{"code":"project_spend_limit_exceeded"}}')).toBe("exhausted");
    });
    it("429 organization usage limit is exhausted", () => {
      expect(classifyError("openai", 429, '{"error":{"code":"organization_usage_limit_exceeded"}}')).toBe(
        "exhausted",
      );
    });
    it("400 with credit-balance text is NOT exhausted for non-Anthropic providers", () => {
      expect(classifyError("openai", 400, "credit balance is too low")).toBe("fatal");
    });
  });

  describe("DeepSeek", () => {
    it("429 rate limit is retry", () => {
      expect(classifyError("deepseek", 429, '{"error":{"message":"Rate Limit Reached"}}')).toBe("retry");
    });
    it("429 with billing text is exhausted", () => {
      expect(classifyError("deepseek", 429, "please check your billing")).toBe("exhausted");
    });
    it("503 server busy is retry", () => {
      expect(classifyError("deepseek", 503, "Server Overloaded")).toBe("retry");
    });
  });

  it("matches markers case-insensitively and on plain text", () => {
    expect(classifyError("openai", 429, "INSUFFICIENT_QUOTA")).toBe("exhausted");
    expect(classifyError("anthropic", 429, "Usage Limit reached")).toBe("exhausted");
  });

  it("unknown statuses are retry", () => {
    expect(classifyError("openai", 408, "")).toBe("retry");
    expect(classifyError("openai", 409, "")).toBe("retry");
    expect(classifyError("openai", 302, "")).toBe("retry");
    expect(classifyError("openai", Number.NaN, "")).toBe("retry");
  });
});

describe("cooldownUntil", () => {
  const now = new Date("2026-03-01T12:00:00Z");
  const HOUR = 3_600_000;
  it("defaults to 60 minutes", () => {
    expect(cooldownUntil(now, null).getTime() - now.getTime()).toBe(HOUR);
  });
  it("a shorter Retry-After does not shorten the cooldown", () => {
    expect(cooldownUntil(now, 5_000).getTime() - now.getTime()).toBe(HOUR);
    expect(cooldownUntil(now, 0).getTime() - now.getTime()).toBe(HOUR);
    expect(cooldownUntil(now, -10).getTime() - now.getTime()).toBe(HOUR);
    expect(cooldownUntil(now, Number.NaN).getTime() - now.getTime()).toBe(HOUR);
  });
  it("a longer Retry-After wins", () => {
    expect(cooldownUntil(now, 3 * HOUR).getTime() - now.getTime()).toBe(3 * HOUR);
  });
  it("does not mutate now", () => {
    cooldownUntil(now, null);
    expect(now.toISOString()).toBe("2026-03-01T12:00:00.000Z");
  });
});

describe("isAvailable", () => {
  const now = new Date("2026-03-01T12:00:00Z");
  it("is true without state", () => {
    expect(isAvailable(undefined, now)).toBe(true);
  });
  it("is false while the cooldown is in the future", () => {
    expect(isAvailable({ exhaustedUntil: new Date("2026-03-01T12:00:01Z"), reason: "x" }, now)).toBe(false);
  });
  it("is true exactly at and after expiry", () => {
    expect(isAvailable({ exhaustedUntil: now, reason: "x" }, now)).toBe(true);
    expect(isAvailable({ exhaustedUntil: new Date("2026-03-01T11:00:00Z"), reason: "x" }, now)).toBe(true);
  });
});
