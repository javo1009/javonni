import { describe, expect, it } from "vitest";
import { classifyError } from "../failover";

// CLI-derived bodies (login-based providers) and the guarantee that API behaviour is unchanged.
describe("classifyError with CLI phrases", () => {
  it.each([
    [429, "usage limit reached: 5-hour limit reached ∙ resets 3pm"],
    [429, "usage limit reached: You've hit your usage limit. Try again in 2 days."],
    [500, "Claude AI usage limit reached|1731000000"],
    [0, "5-hour limit reached"],
    [500, "You have hit your usage limit"],
    [500, "weekly limit exceeded"],
  ])("limit text (%s) -> exhausted", (status, body) => {
    expect(classifyError("anthropic", status, body)).toBe("exhausted");
    expect(classifyError("openai", status, body)).toBe("exhausted");
  });

  it.each([
    [401, "claude CLI is not logged in (run `claude login`): Invalid API key"],
    [500, "Not logged in · Please run /login"],
    [0, "codex CLI is not logged in (run `codex login`)"],
    [500, "login required"],
  ])("login text (%s) -> fatal", (status, body) => {
    expect(classifyError("anthropic", status, body)).toBe("fatal");
    expect(classifyError("openai", status, body)).toBe("fatal");
  });

  it.each([
    [0, "claude CLI not found"],
    [0, "claude CLI timed out after 120000ms"],
    [500, "claude CLI failed: boom"],
    [429, "codex CLI rate limited: slow down"],
    [502, "codex CLI returned no agent message"],
  ])("operational CLI failures (%s) stay retry", (status, body) => {
    expect(classifyError("openai", status, body)).toBe("retry");
  });

  it("does not change existing API classification", () => {
    expect(classifyError("openai", 429, "Rate limit reached for gpt in organization on requests per min")).toBe("retry");
    expect(classifyError("openai", 429, '{"error":{"code":"insufficient_quota"}}')).toBe("exhausted");
    expect(classifyError("anthropic", 429, "usage limit")).toBe("exhausted");
    expect(classifyError("anthropic", 400, "Your credit balance is too low")).toBe("exhausted");
    expect(classifyError("anthropic", 401, "invalid x-api-key")).toBe("fatal");
    expect(classifyError("anthropic", 529, "overloaded")).toBe("retry");
    expect(classifyError("openai", 402, "")).toBe("exhausted");
    expect(classifyError("openai", 0, "network error")).toBe("retry");
  });
});
