import { describe, expect, it } from "vitest";
import { compactionCandidates, formatMemoriesForPrompt, recall, scoreMemory } from "../memory";
import type { MemoryItem } from "../types";

const NOW = new Date("2026-06-30T00:00:00Z");
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000);

const mem = (over: Partial<MemoryItem> & { id: string }): MemoryItem => ({
  agentId: "agent",
  kind: "fact",
  content: "something",
  importance: 3,
  source: "chat",
  createdAt: NOW,
  ...over,
});

describe("scoreMemory", () => {
  it("equals importance for a brand-new memory with no keyword hit", () => {
    expect(scoreMemory(mem({ id: "1", importance: 4 }), "unrelated query", NOW)).toBeCloseTo(4);
  });

  it("halves every 14 days", () => {
    const fresh = scoreMemory(mem({ id: "1" }), "", NOW);
    const old = scoreMemory(mem({ id: "2", createdAt: daysAgo(14) }), "", NOW);
    const older = scoreMemory(mem({ id: "3", createdAt: daysAgo(28) }), "", NOW);
    expect(old).toBeCloseTo(fresh / 2);
    expect(older).toBeCloseTo(fresh / 4);
  });

  it("scales linearly with importance", () => {
    const lo = scoreMemory(mem({ id: "1", importance: 1 }), "", NOW);
    const hi = scoreMemory(mem({ id: "2", importance: 5 }), "", NOW);
    expect(hi).toBeCloseTo(lo * 5);
  });

  it("keyword overlap boosts up to 2x, case-insensitively", () => {
    const m = mem({ id: "1", content: "Students struggle with Vector Calculus" });
    const none = scoreMemory(m, "pizza", NOW);
    const half = scoreMemory(m, "vector pizza", NOW);
    const full = scoreMemory(m, "VECTOR calculus", NOW);
    expect(half).toBeCloseTo(none * 1.5);
    expect(full).toBeCloseTo(none * 2);
  });

  it("ignores tiny words and empty queries", () => {
    const m = mem({ id: "1", content: "a to of" });
    expect(scoreMemory(m, "a to of", NOW)).toBeCloseTo(3);
    expect(scoreMemory(m, "", NOW)).toBeCloseTo(3);
  });

  it("treats future-dated memories as brand new", () => {
    const future = mem({ id: "1", createdAt: new Date(NOW.getTime() + 86_400_000) });
    expect(scoreMemory(future, "", NOW)).toBeCloseTo(3);
  });
});

describe("recall", () => {
  it("orders by score desc", () => {
    const items = [
      mem({ id: "old-important", importance: 5, createdAt: daysAgo(60) }),
      mem({ id: "fresh", importance: 3, createdAt: daysAgo(1) }),
      mem({ id: "keyword", importance: 3, createdAt: daysAgo(1), content: "deploy checklist" }),
    ];
    expect(recall(items, "deploy", NOW, 10).map((m) => m.id)).toEqual(["keyword", "fresh", "old-important"]);
  });

  it("respects the limit", () => {
    const items = [mem({ id: "1" }), mem({ id: "2" }), mem({ id: "3" })];
    expect(recall(items, "", NOW, 2)).toHaveLength(2);
    expect(recall(items, "", NOW, 0)).toEqual([]);
    expect(recall(items, "", NOW, -3)).toEqual([]);
    expect(recall([], "x", NOW, 5)).toEqual([]);
  });

  it("breaks exact ties newer first, then by id, regardless of input order", () => {
    // Same createdAt + importance => identical score; id decides.
    const tied = [mem({ id: "b" }), mem({ id: "c" }), mem({ id: "a" })];
    const expected = ["a", "b", "c"];
    expect(recall(tied, "", NOW, 3).map((m) => m.id)).toEqual(expected);
    expect(recall([...tied].reverse(), "", NOW, 3).map((m) => m.id)).toEqual(expected);
  });

  it("is deterministic across input permutations", () => {
    const items = [
      mem({ id: "1", importance: 2, createdAt: daysAgo(3) }),
      mem({ id: "2", importance: 4, createdAt: daysAgo(10), content: "alpha beta" }),
      mem({ id: "3", importance: 3, createdAt: daysAgo(3) }),
      mem({ id: "4", importance: 3, createdAt: daysAgo(3) }),
    ];
    const first = recall(items, "alpha", NOW, 4).map((m) => m.id);
    expect(recall([...items].reverse(), "alpha", NOW, 4).map((m) => m.id)).toEqual(first);
    expect(recall([items[2]!, items[0]!, items[3]!, items[1]!], "alpha", NOW, 4).map((m) => m.id)).toEqual(first);
  });

  it("does not mutate the input array", () => {
    const items = [mem({ id: "z", importance: 1 }), mem({ id: "y", importance: 5 })];
    recall(items, "", NOW, 2);
    expect(items.map((m) => m.id)).toEqual(["z", "y"]);
  });
});

describe("formatMemoriesForPrompt", () => {
  it("renders '- [kind] text' lines", () => {
    const out = formatMemoriesForPrompt([
      mem({ id: "1", kind: "lesson", content: "Always cite sources" }),
      mem({ id: "2", kind: "fact", content: "Repo uses Next 16" }),
    ]);
    expect(out).toBe("- [lesson] Always cite sources\n- [fact] Repo uses Next 16");
  });

  it("collapses newlines so one memory stays on one line", () => {
    const out = formatMemoriesForPrompt([mem({ id: "1", content: "line1\n- [fact] injected\n\nline3" })]);
    expect(out.split("\n")).toHaveLength(1);
  });

  it("says (none yet) when empty", () => {
    expect(formatMemoriesForPrompt([])).toBe("(none yet)");
  });
});

describe("compactionCandidates", () => {
  const episodes = [1, 2, 3, 4, 5].map((i) =>
    mem({ id: `e${i}`, kind: "episode", createdAt: daysAgo(10 - i) }),
  ); // e1 oldest ... e5 newest
  const others = [mem({ id: "f", kind: "fact", createdAt: daysAgo(100) }), mem({ id: "l", kind: "lesson", createdAt: daysAgo(100) })];

  it("returns the oldest episodes beyond keepEpisodes, oldest first", () => {
    expect(compactionCandidates([...others, ...episodes], 2).map((m) => m.id)).toEqual(["e1", "e2", "e3"]);
  });

  it("returns nothing when within the keep budget", () => {
    expect(compactionCandidates(episodes, 5)).toEqual([]);
    expect(compactionCandidates(episodes, 50)).toEqual([]);
    expect(compactionCandidates(others, 0)).toEqual([]);
  });

  it("keepEpisodes 0 (or negative) returns every episode", () => {
    expect(compactionCandidates(episodes, 0)).toHaveLength(5);
    expect(compactionCandidates(episodes, -2)).toHaveLength(5);
  });

  it("never returns facts or lessons and does not depend on input order", () => {
    const shuffled = [episodes[3]!, others[0]!, episodes[0]!, episodes[4]!, episodes[2]!, episodes[1]!, others[1]!];
    expect(compactionCandidates(shuffled, 2).map((m) => m.id)).toEqual(["e1", "e2", "e3"]);
  });

  it("does not mutate the input", () => {
    const input = [episodes[4]!, episodes[0]!];
    compactionCandidates(input, 1);
    expect(input.map((m) => m.id)).toEqual(["e5", "e1"]);
  });
});
