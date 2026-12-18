import { describe, expect, it } from "vitest";
import {
  assertCanMessage,
  buildTree,
  canMessage,
  childrenOf,
  findChildByName,
  rootOf,
} from "../hierarchy";
import type { AgentNode } from "../types";

const node = (id: string, parentId: string | null, depth: number, over: Partial<AgentNode> = {}): AgentNode => ({
  id,
  parentId,
  name: id.toUpperCase(),
  role: "r",
  preferredProvider: "anthropic",
  level: 1,
  xp: 0,
  depth,
  status: "active",
  ...over,
});

const root = node("root", null, 0, { name: "Super Agent" });
const a = node("a", "root", 1, { name: "Research Scout" });
const b = node("b", "root", 1, { name: "Writer" });
const a1 = node("a1", "a", 2);
const retired = node("old", "root", 1, { status: "retired", name: "Old Timer" });
const all = [root, a, b, a1, retired];

describe("childrenOf / findChildByName / rootOf", () => {
  it("returns active direct children only", () => {
    expect(childrenOf(all, "root").map((n) => n.id)).toEqual(["a", "b"]);
    expect(childrenOf(all, "a").map((n) => n.id)).toEqual(["a1"]);
    expect(childrenOf(all, "b")).toEqual([]);
    expect(childrenOf(all, "nope")).toEqual([]);
  });

  it("finds a child by name case-insensitively", () => {
    expect(findChildByName(all, "root", "research scout")?.id).toBe("a");
    expect(findChildByName(all, "root", "  WRITER ")?.id).toBe("b");
  });

  it("does not find grandchildren, other parents' children, retired or unknown names", () => {
    expect(findChildByName(all, "root", "A1")).toBeUndefined();
    expect(findChildByName(all, "a", "Writer")).toBeUndefined();
    expect(findChildByName(all, "root", "Old Timer")).toBeUndefined();
    expect(findChildByName(all, "root", "ghost")).toBeUndefined();
  });

  it("finds the root, or undefined", () => {
    expect(rootOf(all)?.id).toBe("root");
    expect(rootOf([a, b])).toBeUndefined();
    expect(rootOf([])).toBeUndefined();
    expect(rootOf([{ ...root, status: "retired" }])).toBeUndefined();
  });
});

describe("buildTree", () => {
  it("nests active agents under the root", () => {
    const tree = buildTree(all);
    expect(tree).toHaveLength(1);
    expect(tree[0]!.id).toBe("root");
    expect(tree[0]!.children.map((c) => c.id)).toEqual(["a", "b"]);
    expect(tree[0]!.children[0]!.children.map((c) => c.id)).toEqual(["a1"]);
    expect(tree[0]!.children[1]!.children).toEqual([]);
  });

  it("is independent of input order", () => {
    const tree = buildTree([a1, b, a, root]);
    expect(tree[0]!.children.map((c) => c.id)).toEqual(["b", "a"]);
    expect(tree[0]!.children.find((c) => c.id === "a")!.children[0]!.id).toBe("a1");
  });

  it("drops orphans and survives cycles", () => {
    const orphan = node("o", "missing", 1);
    const x = node("x", "y", 1);
    const y = node("y", "x", 1);
    const tree = buildTree([root, orphan, x, y]);
    expect(tree).toHaveLength(1);
    expect(tree[0]!.children).toEqual([]);
  });

  it("returns an empty tree for no agents and does not mutate input", () => {
    expect(buildTree([])).toEqual([]);
    buildTree(all);
    expect("children" in root).toBe(false);
  });
});

describe("canMessage matrix", () => {
  it("user <-> root only", () => {
    expect(canMessage(null, root)).toBe(true);
    expect(canMessage(root, null)).toBe(true);
    expect(canMessage(null, a)).toBe(false);
    expect(canMessage(a, null)).toBe(false);
    expect(canMessage(null, a1)).toBe(false);
  });

  it("user -> user is not a thing", () => {
    expect(canMessage(null, null)).toBe(false);
  });

  it("parent <-> child", () => {
    expect(canMessage(root, a)).toBe(true);
    expect(canMessage(a, root)).toBe(true);
    expect(canMessage(a, a1)).toBe(true);
    expect(canMessage(a1, a)).toBe(true);
  });

  it("never siblings", () => {
    expect(canMessage(a, b)).toBe(false);
    expect(canMessage(b, a)).toBe(false);
  });

  it("never self", () => {
    expect(canMessage(root, root)).toBe(false);
    expect(canMessage(a, a)).toBe(false);
  });

  it("never grandparent <-> grandchild", () => {
    expect(canMessage(root, a1)).toBe(false);
    expect(canMessage(a1, root)).toBe(false);
  });

  it("never with retired agents", () => {
    expect(canMessage(root, retired)).toBe(false);
    expect(canMessage(retired, root)).toBe(false);
    expect(canMessage(null, { ...root, status: "retired" })).toBe(false);
  });
});

describe("assertCanMessage", () => {
  it("passes silently when allowed", () => {
    expect(() => assertCanMessage(null, root)).not.toThrow();
    expect(() => assertCanMessage(root, a)).not.toThrow();
  });

  it("throws a clear message naming both parties", () => {
    expect(() => assertCanMessage(a, b)).toThrow(/"Research Scout".*"Writer"/);
    expect(() => assertCanMessage(null, a)).toThrow(/the user.*"Research Scout"/);
    expect(() => assertCanMessage(root, null)).not.toThrow();
    expect(() => assertCanMessage(a, null)).toThrow(/"Research Scout".*the user/);
  });
});
