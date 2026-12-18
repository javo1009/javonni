import type { AgentNode, TurnLimits } from "./types";

// XP / levels / spawn slots. Pure: no DB, no clock, no env.

export const LEVEL_CAP = 20;

/** Total XP needed to *reach* `level` (level 1 -> 0, 2 -> 100, 3 -> 300, …). */
export function xpToReachLevel(level: number): number {
  if (!Number.isFinite(level) || level <= 1) return 0;
  const l = Math.floor(level);
  return 50 * l * (l - 1);
}

function sanitizeXp(xp: number): number {
  return Number.isFinite(xp) && xp > 0 ? Math.floor(xp) : 0;
}

/** Level for a total XP amount, capped at LEVEL_CAP. */
export function levelForXp(xp: number): number {
  const total = sanitizeXp(xp);
  let level = 1;
  while (level < LEVEL_CAP && total >= xpToReachLevel(level + 1)) level++;
  return level;
}

export type LevelProgress = {
  level: number;
  xpIntoLevel: number;
  /** Size of the current level band; 0 at the level cap. */
  xpForNextLevel: number;
  isMax: boolean;
};

export function progressInLevel(xp: number): LevelProgress {
  const total = sanitizeXp(xp);
  const level = levelForXp(total);
  const floor = xpToReachLevel(level);
  if (level >= LEVEL_CAP) {
    return { level, xpIntoLevel: total - floor, xpForNextLevel: 0, isMax: true };
  }
  return {
    level,
    xpIntoLevel: total - floor,
    xpForNextLevel: xpToReachLevel(level + 1) - floor,
    isMax: false,
  };
}

export const XP_EVENTS = {
  taskCompleted: 10,
  delegationSucceeded: 5,
  failoverSurvived: 3,
  lessonLearned: 4,
  repoAdopted: 25,
} as const;

/** Add XP; the level never goes down and may jump several levels at once. */
export function awardXp(
  agent: { xp: number; level: number },
  amount: number,
): { xp: number; level: number; leveledUp: boolean } {
  if (!Number.isFinite(amount) || amount <= 0) {
    return { xp: agent.xp, level: agent.level, leveledUp: false };
  }
  const xp = sanitizeXp(agent.xp) + Math.floor(amount);
  const level = Math.max(levelForXp(xp), agent.level);
  return { xp, level, leveledUp: level > agent.level };
}

/** How many active children an agent may have. 0 when it sits at the depth limit. */
export function slotsFor(
  agent: Pick<AgentNode, "level" | "depth">,
  limits: Pick<TurnLimits, "maxDepth">,
): number {
  if (agent.depth >= limits.maxDepth) return 0;
  const base = 1 + Math.floor(Math.max(agent.level, 0) / 2);
  return base + (agent.depth === 0 ? 2 : 0);
}

export type SpawnDecision = { ok: true } | { ok: false; reason: string };

export function canSpawn(parent: AgentNode, all: AgentNode[], limits: TurnLimits): SpawnDecision {
  if (parent.status === "retired") {
    return { ok: false, reason: `${parent.name} is retired and cannot create sub-agents.` };
  }
  if (parent.depth + 1 > limits.maxDepth) {
    return {
      ok: false,
      reason: `${parent.name} is already at the maximum depth (${limits.maxDepth}); no deeper sub-agents are allowed.`,
    };
  }
  const slots = slotsFor(parent, limits);
  const activeChildren = all.filter((a) => a.parentId === parent.id && a.status === "active").length;
  if (activeChildren >= slots) {
    return {
      ok: false,
      reason: `${parent.name} has no free slot (${activeChildren}/${slots} sub-agents); level up to unlock more.`,
    };
  }
  const activeTotal = all.filter((a) => a.status === "active").length;
  if (activeTotal >= limits.maxTotalAgents) {
    return {
      ok: false,
      reason: `The agent limit is reached (${activeTotal}/${limits.maxTotalAgents} active agents).`,
    };
  }
  return { ok: true };
}
