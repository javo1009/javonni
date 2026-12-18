import { describe, expect, it } from "vitest";
import {
  LEVEL_CAP,
  XP_EVENTS,
  awardXp,
  canSpawn,
  levelForXp,
  progressInLevel,
  slotsFor,
  xpToReachLevel,
} from "../gamification";
import { DEFAULT_LIMITS, type AgentNode } from "../types";

const node = (over: Partial<AgentNode> & { id: string }): AgentNode => ({
  parentId: null,
  name: over.id,
  role: "r",
  preferredProvider: "anthropic",
  level: 1,
  xp: 0,
  depth: 0,
  status: "active",
  ...over,
});

describe("levels", () => {
  it("xpToReachLevel follows 50*l*(l-1)", () => {
    expect(xpToReachLevel(1)).toBe(0);
    expect(xpToReachLevel(2)).toBe(100);
    expect(xpToReachLevel(3)).toBe(300);
    expect(xpToReachLevel(20)).toBe(19_000);
    expect(xpToReachLevel(0)).toBe(0);
    expect(xpToReachLevel(-4)).toBe(0);
  });

  it("levelForXp hits the boundaries exactly", () => {
    expect(levelForXp(0)).toBe(1);
    expect(levelForXp(99)).toBe(1);
    expect(levelForXp(100)).toBe(2);
    expect(levelForXp(299)).toBe(2);
    expect(levelForXp(300)).toBe(3);
  });

  it("caps at LEVEL_CAP", () => {
    expect(LEVEL_CAP).toBe(20);
    expect(levelForXp(xpToReachLevel(LEVEL_CAP) - 1)).toBe(19);
    expect(levelForXp(xpToReachLevel(LEVEL_CAP))).toBe(20);
    expect(levelForXp(10_000_000)).toBe(20);
  });

  it("treats negative / NaN xp as zero", () => {
    expect(levelForXp(-50)).toBe(1);
    expect(levelForXp(Number.NaN)).toBe(1);
    expect(progressInLevel(-5)).toEqual({ level: 1, xpIntoLevel: 0, xpForNextLevel: 100, isMax: false });
  });
});

describe("progressInLevel", () => {
  it("reports position inside the current band", () => {
    expect(progressInLevel(0)).toEqual({ level: 1, xpIntoLevel: 0, xpForNextLevel: 100, isMax: false });
    expect(progressInLevel(150)).toEqual({ level: 2, xpIntoLevel: 50, xpForNextLevel: 200, isMax: false });
    expect(progressInLevel(300)).toEqual({ level: 3, xpIntoLevel: 0, xpForNextLevel: 300, isMax: false });
  });

  it("at the cap: isMax with a zero-size next band", () => {
    const p = progressInLevel(xpToReachLevel(20) + 7);
    expect(p).toEqual({ level: 20, xpIntoLevel: 7, xpForNextLevel: 0, isMax: true });
    expect(progressInLevel(10_000_000).isMax).toBe(true);
  });

  it("level 19 just below the cap is not max", () => {
    const p = progressInLevel(xpToReachLevel(20) - 1);
    expect(p.level).toBe(19);
    expect(p.isMax).toBe(false);
    expect(p.xpIntoLevel + 1).toBe(p.xpForNextLevel);
  });
});

describe("XP_EVENTS", () => {
  it("has the documented values", () => {
    expect(XP_EVENTS).toEqual({
      taskCompleted: 10,
      delegationSucceeded: 5,
      failoverSurvived: 3,
      lessonLearned: 4,
      repoAdopted: 25,
    });
  });
});

describe("awardXp", () => {
  it("adds xp without leveling", () => {
    expect(awardXp({ xp: 0, level: 1 }, 10)).toEqual({ xp: 10, level: 1, leveledUp: false });
  });

  it("levels up at the boundary", () => {
    expect(awardXp({ xp: 95, level: 1 }, 5)).toEqual({ xp: 100, level: 2, leveledUp: true });
  });

  it("can jump several levels at once", () => {
    expect(awardXp({ xp: 0, level: 1 }, 1000)).toEqual({ xp: 1000, level: 5, leveledUp: true });
  });

  it("amount <= 0 or NaN leaves the agent unchanged", () => {
    for (const amount of [0, -10, Number.NaN]) {
      expect(awardXp({ xp: 40, level: 1 }, amount)).toEqual({ xp: 40, level: 1, leveledUp: false });
    }
  });

  it("never lowers an already higher stored level", () => {
    expect(awardXp({ xp: 0, level: 4 }, 10)).toEqual({ xp: 10, level: 4, leveledUp: false });
  });

  it("stays at the cap", () => {
    const start = { xp: xpToReachLevel(20), level: 20 };
    expect(awardXp(start, 500)).toEqual({ xp: start.xp + 500, level: 20, leveledUp: false });
  });

  it("does not mutate its input", () => {
    const a = { xp: 0, level: 1 };
    awardXp(a, 500);
    expect(a).toEqual({ xp: 0, level: 1 });
  });
});

describe("slotsFor", () => {
  const limits = { maxDepth: 3 };
  it("is 1 + floor(level/2), +2 for the root", () => {
    expect(slotsFor({ level: 1, depth: 1 }, limits)).toBe(1);
    expect(slotsFor({ level: 2, depth: 1 }, limits)).toBe(2);
    expect(slotsFor({ level: 5, depth: 2 }, limits)).toBe(3);
    expect(slotsFor({ level: 1, depth: 0 }, limits)).toBe(3);
    expect(slotsFor({ level: 20, depth: 0 }, limits)).toBe(13);
  });
  it("is 0 at or beyond maxDepth", () => {
    expect(slotsFor({ level: 20, depth: 3 }, limits)).toBe(0);
    expect(slotsFor({ level: 20, depth: 4 }, limits)).toBe(0);
  });
});

describe("canSpawn", () => {
  const limits = DEFAULT_LIMITS;
  const root = node({ id: "root", level: 1, depth: 0 }); // 3 slots

  it("allows when there is room", () => {
    expect(canSpawn(root, [root], limits)).toEqual({ ok: true });
  });

  it("refuses a retired parent", () => {
    const r = canSpawn({ ...root, status: "retired" }, [root], limits);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/retired/);
  });

  it("refuses when the parent is at max depth", () => {
    const deep = node({ id: "d", parentId: "root", depth: 3, level: 10 });
    const r = canSpawn(deep, [root, deep], limits);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/depth/i);
  });

  it("refuses when depth + 1 exceeds a lowered maxDepth", () => {
    const child = node({ id: "c", parentId: "root", depth: 1 });
    const r = canSpawn(child, [root, child], { ...limits, maxDepth: 1 });
    expect(r.ok).toBe(false);
  });

  it("refuses when all slots are used by active children", () => {
    const kids = [1, 2, 3].map((i) => node({ id: `k${i}`, parentId: "root", depth: 1 }));
    const r = canSpawn(root, [root, ...kids], limits);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/slot/);
  });

  it("retired children do not occupy slots", () => {
    const kids = [1, 2, 3].map((i) =>
      node({ id: `k${i}`, parentId: "root", depth: 1, status: i === 3 ? "retired" : "active" }),
    );
    expect(canSpawn(root, [root, ...kids], limits)).toEqual({ ok: true });
  });

  it("a higher level unlocks more slots", () => {
    const kids = [1, 2, 3].map((i) => node({ id: `k${i}`, parentId: "root", depth: 1 }));
    const leveled = { ...root, level: 2 }; // 4 slots
    expect(canSpawn(leveled, [leveled, ...kids], limits)).toEqual({ ok: true });
  });

  it("refuses when the total active agent cap is reached", () => {
    const r = canSpawn(root, [root], { ...limits, maxTotalAgents: 1 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/limit/i);
  });

  it("retired agents do not count towards the total cap", () => {
    const gone = node({ id: "gone", parentId: "root", depth: 1, status: "retired" });
    expect(canSpawn(root, [root, gone], { ...limits, maxTotalAgents: 2 })).toEqual({ ok: true });
  });
});
