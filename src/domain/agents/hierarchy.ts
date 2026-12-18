import type { AgentNode } from "./types";

// Agent tree helpers. Only *active* agents take part: retired agents are invisible here.

export type TreeNode = AgentNode & { children: TreeNode[] };

const active = (a: AgentNode) => a.status === "active";

/** Active direct children of `id`, in input order. */
export function childrenOf(all: AgentNode[], id: string): AgentNode[] {
  return all.filter((a) => active(a) && a.parentId === id);
}

/** Active direct child of `parentId` with this name (case-insensitive, trimmed). */
export function findChildByName(
  all: AgentNode[],
  parentId: string,
  name: string,
): AgentNode | undefined {
  const wanted = name.trim().toLowerCase();
  return childrenOf(all, parentId).find((a) => a.name.trim().toLowerCase() === wanted);
}

/** The Super Agent: the active agent without a parent. */
export function rootOf(all: AgentNode[]): AgentNode | undefined {
  return all.find((a) => active(a) && a.parentId === null);
}

/** Nested tree of active agents reachable from a root. Orphans and cycles are dropped. */
export function buildTree(all: AgentNode[]): TreeNode[] {
  const visited = new Set<string>();
  const build = (node: AgentNode): TreeNode => {
    visited.add(node.id);
    const children = childrenOf(all, node.id)
      .filter((c) => !visited.has(c.id))
      .map(build);
    return { ...node, children };
  };
  return all.filter((a) => active(a) && a.parentId === null && !visited.has(a.id)).map(build);
}

/**
 * Who may talk to whom. `null` is the human user. The user talks to the root only;
 * agents talk to their direct parent or direct children only (no siblings, no self).
 */
export function canMessage(from: AgentNode | null, to: AgentNode | null): boolean {
  if (from === null && to === null) return false;
  if (from === null) return to !== null && active(to) && to.parentId === null;
  if (to === null) return active(from) && from.parentId === null;
  if (!active(from) || !active(to)) return false;
  if (from.id === to.id) return false;
  return to.parentId === from.id || from.parentId === to.id;
}

const label = (a: AgentNode | null) => (a === null ? "the user" : `"${a.name}"`);

export function assertCanMessage(from: AgentNode | null, to: AgentNode | null): void {
  if (!canMessage(from, to)) {
    throw new Error(
      `${label(from)} may not message ${label(to)}: only the user <-> Super Agent and parent <-> child links are allowed.`,
    );
  }
}
