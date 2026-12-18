import type { MemoryItem } from "./types";

// Memory scoring / recall / compaction. Pure: `now` is always a parameter.

const DAY_MS = 24 * 60 * 60 * 1000;
export const HALF_LIFE_DAYS = 14;

function tokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const t of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (t.length >= 3) out.add(t);
  }
  return out;
}

/** importance x recency decay (half-life 14 days) x (1 + share of query keywords found in the memory). */
export function scoreMemory(m: MemoryItem, query: string, now: Date): number {
  const ageDays = Math.max(0, (now.getTime() - m.createdAt.getTime()) / DAY_MS);
  const decay = Math.pow(0.5, ageDays / HALF_LIFE_DAYS);
  const q = tokens(query);
  let overlap = 0;
  if (q.size > 0) {
    const content = tokens(m.content);
    let hits = 0;
    for (const t of q) if (content.has(t)) hits++;
    overlap = hits / q.size;
  }
  return m.importance * decay * (1 + overlap);
}

/** Top `limit` memories, best first. Ties: newer first, then id, so the order is deterministic. */
export function recall(
  memories: MemoryItem[],
  query: string,
  now: Date,
  limit: number,
): MemoryItem[] {
  if (!(limit > 0)) return [];
  return memories
    .map((m) => ({ m, score: scoreMemory(m, query, now) }))
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.m.createdAt.getTime() - a.m.createdAt.getTime() ||
        (a.m.id < b.m.id ? -1 : a.m.id > b.m.id ? 1 : 0),
    )
    .slice(0, Math.floor(limit))
    .map((x) => x.m);
}

/** "- [kind] text" lines (whitespace collapsed so one memory is always one line). */
export function formatMemoriesForPrompt(items: MemoryItem[]): string {
  if (items.length === 0) return "(none yet)";
  return items.map((m) => `- [${m.kind}] ${m.content.replace(/\s+/g, " ").trim()}`).join("\n");
}

/** Episodes to summarize/delete: everything but the newest `keepEpisodes`, oldest first. */
export function compactionCandidates(memories: MemoryItem[], keepEpisodes: number): MemoryItem[] {
  const keep = Math.max(0, Math.floor(keepEpisodes) || 0);
  const newestFirst = memories
    .filter((m) => m.kind === "episode")
    .sort(
      (a, b) =>
        b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
  return newestFirst.slice(keep).reverse();
}
