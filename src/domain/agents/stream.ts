import type { ProviderId } from "./types";

// Pure SSE framing and incremental parsing for streaming Super Agent chat turns.
// Zero framework or database imports.

export const STREAM_EVENT_TYPES = [
  "agent_started",
  "delegated",
  "reply",
  "done",
  "error",
] as const;

export type StreamEventType = (typeof STREAM_EVENT_TYPES)[number];

export type RuntimeStreamEvent =
  | { type: "agent_started"; agentName: string; depth: number; role: string }
  | {
      type: "delegated";
      fromAgent: string;
      toAgent: string;
      task: string;
      spawned: boolean;
    }
  | { type: "reply"; agentName: string; reply: string; provider: ProviderId | null };

export type ChatStreamEvent<TResult = unknown> =
  | RuntimeStreamEvent
  | { type: "done"; result: TResult }
  | { type: "error"; error: string };

const EVENT_TYPE_SET = new Set<string>(STREAM_EVENT_TYPES);

/** Format one event as a standard Server-Sent Events frame. */
export function formatSseEvent<T>(event: ChatStreamEvent<T>): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

function isStreamEvent<T>(value: unknown): value is ChatStreamEvent<T> {
  if (typeof value !== "object" || value === null || !("type" in value)) return false;
  const type = (value as { type: unknown }).type;
  if (typeof type !== "string" || !EVENT_TYPE_SET.has(type)) return false;
  const obj = value as Record<string, unknown>;
  switch (type) {
    case "agent_started":
      return (
        typeof obj.agentName === "string" &&
        typeof obj.depth === "number" &&
        typeof obj.role === "string"
      );
    case "delegated":
      return (
        typeof obj.fromAgent === "string" &&
        typeof obj.toAgent === "string" &&
        typeof obj.task === "string" &&
        typeof obj.spawned === "boolean"
      );
    case "reply":
      return (
        typeof obj.agentName === "string" &&
        typeof obj.reply === "string" &&
        (obj.provider === null || typeof obj.provider === "string")
      );
    case "done":
      return "result" in obj;
    case "error":
      return typeof obj.error === "string";
    default:
      return false;
  }
}

/**
 * Incremental SSE frame parser that handles arbitrary chunk splits, CRLF line endings,
 * and multiple events arriving in a single chunk. Malformed frames are ignored safely.
 */
export function createSseParser<T = unknown>(onEvent: (event: ChatStreamEvent<T>) => void): {
  push(chunk: string): void;
  flush(): void;
} {
  let buffer = "";

  function emitBlock(block: string) {
    const lines = block.split("\n");
    let eventName: string | undefined;
    const dataLines: string[] = [];

    for (const line of lines) {
      if (!line || line.startsWith(":")) continue;
      const colon = line.indexOf(":");
      const field = colon === -1 ? line : line.slice(0, colon);
      let value = colon === -1 ? "" : line.slice(colon + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "event") eventName = value;
      else if (field === "data") dataLines.push(value);
    }

    if (dataLines.length === 0) return;
    try {
      const parsed: unknown = JSON.parse(dataLines.join("\n"));
      if (!isStreamEvent<T>(parsed)) return;
      if (eventName && eventName !== parsed.type) return;
      onEvent(parsed);
    } catch {
      // Ignore malformed JSON frames.
    }
  }

  return {
    push(chunk: string) {
      buffer += chunk.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      let sep = buffer.indexOf("\n\n");
      while (sep !== -1) {
        emitBlock(buffer.slice(0, sep));
        buffer = buffer.slice(sep + 2);
        sep = buffer.indexOf("\n\n");
      }
    },
    flush() {
      if (buffer.trim()) emitBlock(buffer);
      buffer = "";
    },
  };
}
