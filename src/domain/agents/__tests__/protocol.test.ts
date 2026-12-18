import { describe, expect, it } from "vitest";
import { parseAgentReply } from "../protocol";

const full = {
  reply: "Done.",
  delegate: [{ to: "Scout", task: "look it up" }],
  spawn: [{ name: "Helper", role: "helps", provider: "openai", task: "start" }],
  memory: [{ kind: "lesson", content: "be brief", importance: 4 }],
};

describe("parseAgentReply", () => {
  it("parses bare JSON", () => {
    expect(parseAgentReply(JSON.stringify(full))).toEqual(full);
  });

  it("applies defaults for omitted fields", () => {
    const r = parseAgentReply('{"reply":"hi","memory":[{"content":"x"}]}');
    expect(r.reply).toBe("hi");
    expect(r.delegate).toEqual([]);
    expect(r.spawn).toEqual([]);
    expect(r.memory).toEqual([{ kind: "fact", content: "x", importance: 3 }]);
  });

  it("parses JSON in a ```json fence", () => {
    const text = "Here you go:\n```json\n" + JSON.stringify(full, null, 2) + "\n```\nbye";
    expect(parseAgentReply(text)).toEqual(full);
  });

  it("parses JSON in an unlabelled fence", () => {
    expect(parseAgentReply("```\n" + JSON.stringify(full) + "\n```")).toEqual(full);
  });

  it("parses JSON embedded in prose", () => {
    const text = `Sure! ${JSON.stringify(full)} Hope that helps.`;
    expect(parseAgentReply(text)).toEqual(full);
  });

  it("tolerates surrounding whitespace and trims fields", () => {
    expect(parseAgentReply('  \n {"reply":"  padded  "} \n').reply).toBe("padded");
  });

  it("falls back to the plain text for garbage", () => {
    const r = parseAgentReply("I could not follow the format, sorry.");
    expect(r).toEqual({ reply: "I could not follow the format, sorry.", delegate: [], spawn: [], memory: [] });
  });

  it("falls back for broken JSON", () => {
    const r = parseAgentReply('{"reply": "oops", ');
    expect(r.reply).toBe('{"reply": "oops",');
    expect(r.delegate).toEqual([]);
  });

  it("falls back for empty input", () => {
    expect(parseAgentReply("").reply).toBe("(no answer)");
    expect(parseAgentReply("   \n ").reply).toBe("(no answer)");
  });

  it("falls back when JSON is valid but has the wrong shape (no delegation leaks through)", () => {
    const r = parseAgentReply('{"delegate":[{"to":"X","task":"y"}]}');
    expect(r.delegate).toEqual([]);
    expect(r.reply).toContain("delegate");
  });

  it("falls back on invalid field values instead of partially accepting", () => {
    const bad = { ...full, memory: [{ kind: "secret", content: "x" }] };
    const r = parseAgentReply(JSON.stringify(bad));
    expect(r.memory).toEqual([]);
    expect(r.delegate).toEqual([]);
    expect(r.reply).toBe(JSON.stringify(bad));
  });

  it("rejects an unknown provider in spawn", () => {
    const bad = { reply: "x", spawn: [{ name: "n", role: "r", provider: "gemini", task: "t" }] };
    expect(parseAgentReply(JSON.stringify(bad)).spawn).toEqual([]);
  });

  it("rejects out-of-range importance and over-long fields", () => {
    for (const memory of [
      [{ content: "x", importance: 6 }],
      [{ content: "x", importance: 0 }],
      [{ content: "x", importance: 2.5 }],
      [{ content: "x".repeat(1001) }],
      [{ content: "   " }],
    ]) {
      expect(parseAgentReply(JSON.stringify({ reply: "r", memory })).memory).toEqual([]);
    }
    const longTask = { reply: "r", delegate: [{ to: "a", task: "t".repeat(2001) }] };
    expect(parseAgentReply(JSON.stringify(longTask)).delegate).toEqual([]);
  });

  it("rejects too many delegates / spawns / memories", () => {
    const d = Array.from({ length: 7 }, (_, i) => ({ to: `c${i}`, task: "t" }));
    expect(parseAgentReply(JSON.stringify({ reply: "r", delegate: d })).delegate).toEqual([]);
    const s = Array.from({ length: 4 }, (_, i) => ({ name: `c${i}`, role: "r", task: "t" }));
    expect(parseAgentReply(JSON.stringify({ reply: "r", spawn: s })).spawn).toEqual([]);
    const m = Array.from({ length: 6 }, () => ({ content: "c" }));
    expect(parseAgentReply(JSON.stringify({ reply: "r", memory: m })).memory).toEqual([]);
  });

  it("oversize reply in valid JSON falls back to text truncated at 8000 chars", () => {
    const r = parseAgentReply(JSON.stringify({ reply: "x".repeat(9000) }));
    expect(r.reply.length).toBe(8000);
    expect(r.delegate).toEqual([]);
  });

  it("oversize plain text is truncated at 8000 chars", () => {
    expect(parseAgentReply("y".repeat(20_000)).reply).toHaveLength(8000);
  });

  it("an empty reply string is invalid and falls back", () => {
    const r = parseAgentReply('{"reply":"   "}');
    expect(r.reply).toBe('{"reply":"   "}');
  });
});
