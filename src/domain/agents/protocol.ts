import * as z from "zod";
import { PROVIDERS } from "./types";

// The structured answer every agent is asked to give. Models are untrusted:
// everything here is validated, and `spawn` entries are only *requests* that
// gamification.canSpawn() may still refuse.

export const MemoryWriteSchema = z.object({
  kind: z.enum(["fact", "episode", "lesson"]).default("fact"),
  content: z.string().trim().min(1).max(1000),
  importance: z.number().int().min(1).max(5).default(3),
});

export const DelegateSchema = z.object({
  /** Name of an existing direct child of the replying agent. */
  to: z.string().trim().min(1).max(60),
  task: z.string().trim().min(1).max(2000),
});

export const SpawnSchema = z.object({
  name: z.string().trim().min(1).max(60),
  role: z.string().trim().min(1).max(300),
  provider: z.enum(PROVIDERS).optional(),
  /** First task for the new child. */
  task: z.string().trim().min(1).max(2000),
});

export const AgentReplySchema = z.object({
  reply: z.string().trim().min(1).max(8000),
  // A wrong, missing or malformed quiz answer only affects the retry queue.
  academyAnswer: z.enum(["A", "B"]).optional().catch(undefined),
  delegate: z.array(DelegateSchema).max(6).default([]),
  spawn: z.array(SpawnSchema).max(3).default([]),
  memory: z.array(MemoryWriteSchema).max(5).default([]),
});

export type AgentReply = z.infer<typeof AgentReplySchema>;
export type MemoryWrite = z.infer<typeof MemoryWriteSchema>;

/**
 * Parse a model answer into an AgentReply. Accepts bare JSON, JSON in a ```json fence,
 * or JSON embedded in prose. Falls back to treating the whole text as a plain reply
 * (no delegation) so a model that ignores the format never breaks a turn.
 */
export function parseAgentReply(text: string): AgentReply {
  return readAgentReply(text).reply;
}

/** Keep the fallback visible to the runtime without changing the public reply shape. */
export function readAgentReply(text: string): { reply: AgentReply; structured: boolean } {
  const candidates: string[] = [];
  const trimmed = text.trim();
  candidates.push(trimmed);
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fence?.[1]) candidates.push(fence[1].trim());
  const first = trimmed.indexOf("{");
  const last = trimmed.lastIndexOf("}");
  if (first !== -1 && last > first) candidates.push(trimmed.slice(first, last + 1));

  for (const c of candidates) {
    try {
      const parsed = AgentReplySchema.safeParse(JSON.parse(c));
      if (parsed.success) return { reply: parsed.data, structured: true };
    } catch {
      // try the next candidate
    }
  }
  return {
    structured: false,
    reply: {
      reply: trimmed.slice(0, 8000) || "(no answer)",
      delegate: [],
      spawn: [],
      memory: [],
    },
  };
}
