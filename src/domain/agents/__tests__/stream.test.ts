import { describe, expect, it } from "vitest";
import { createSseParser, formatSseEvent, type ChatStreamEvent } from "../stream";

describe("SSE stream formatting and parsing", () => {
  it("round-trips all 5 event types in order", () => {
    const events: ChatStreamEvent<{ reply: string }>[] = [
      { type: "agent_started", agentName: "Super Agent", depth: 0, role: "root" },
      {
        type: "delegated",
        fromAgent: "Super Agent",
        toAgent: "Scout",
        task: "Check docs",
        spawned: true,
      },
      { type: "reply", agentName: "Super Agent", reply: "All set", provider: "anthropic" },
      { type: "done", result: { reply: "All set" } },
      { type: "error", error: "Provider exhausted" },
    ];

    const wire = events.map((e) => formatSseEvent(e)).join("");
    const received: ChatStreamEvent<{ reply: string }>[] = [];
    const parser = createSseParser<{ reply: string }>((ev) => received.push(ev));
    parser.push(wire);
    parser.flush();
    expect(received).toEqual(events);
  });

  it("handles arbitrary single-character chunk splits and CRLF endings", () => {
    const events: ChatStreamEvent<string>[] = [
      { type: "agent_started", agentName: "Super Agent", depth: 0, role: "root" },
      { type: "reply", agentName: "Super Agent", reply: "Line 1\nLine 2", provider: null },
      { type: "done", result: "ok" },
    ];

    const wire = events.map((e) => formatSseEvent(e).replace(/\n/g, "\r\n")).join("");
    const received: ChatStreamEvent<string>[] = [];
    const parser = createSseParser<string>((ev) => received.push(ev));
    for (const ch of wire) parser.push(ch);
    parser.flush();
    expect(received).toEqual(events);
  });

  it("ignores comments, unknown event types, mismatched names, and malformed JSON", () => {
    const received: ChatStreamEvent<unknown>[] = [];
    const parser = createSseParser((ev) => received.push(ev));
    parser.push(
      [
        ": keepalive",
        "",
        "event: unknown",
        'data: {"type":"unknown"}',
        "",
        "event: reply",
        'data: {"type":"done","result":{}}',
        "",
        "event: error",
        "data: {not json",
        "",
        "event: error",
        'data: {"type":"error","error":"valid"}',
        "",
        "",
      ].join("\n"),
    );
    parser.flush();
    expect(received).toEqual([{ type: "error", error: "valid" }]);
  });
});
