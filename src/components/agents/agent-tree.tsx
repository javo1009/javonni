import Link from "next/link";
import {
  Badge,
  Card,
  CardBody,
  CardHeader,
  EmptyState,
  ProgressBar,
} from "@/components/ui";
import { cn } from "@/lib/cn";
import { plural } from "@/lib/format";
import type { AgentView } from "@/services/agents/api-types";

type Node = AgentView & { kids: Node[] };

function toTree(all: AgentView[]): Node[] {
  const byId = new Map<string, Node>(
    all.map((a) => [a.id, { ...a, kids: [] }]),
  );
  const roots: Node[] = [];
  for (const n of byId.values()) {
    const parent = n.parentId ? byId.get(n.parentId) : undefined;
    (parent ? parent.kids : roots).push(n);
  }
  const sort = (xs: Node[]) => {
    xs.sort((a, b) => a.name.localeCompare(b.name));
    xs.forEach((x) => sort(x.kids));
  };
  sort(roots);
  return roots;
}

function AgentItem({ node, selectedId }: { node: Node; selectedId?: string }) {
  const selected = node.id === selectedId;
  const isMax = node.xpForNextLevel === 0;
  return (
    <li>
      <div
        className={cn(
          "rounded-lg border p-3",
          selected
            ? "border-brand bg-brand-soft/40"
            : "border-border bg-surface-2/40",
        )}
      >
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Link
            href={`/admin/agents?agent=${node.id}#memory`}
            aria-current={selected ? "true" : undefined}
            className="font-semibold text-link underline-offset-2 hover:underline"
          >
            {node.name}
          </Link>
          <Badge tone="brand">Lv {node.level}</Badge>
          <Badge>{node.preferredProvider}</Badge>
        </div>
        <p className="mt-1 text-sm text-ink-2">{node.role}</p>
        <div className="mt-2.5">
          <ProgressBar
            value={isMax ? 1 : node.xpIntoLevel}
            max={isMax ? 1 : node.xpForNextLevel}
            label={`${node.name} progress to the next level`}
          />
          <p className="tabular mt-1 text-xs text-ink-2">
            {isMax
              ? `Max level · ${node.xp} XP`
              : `${node.xpIntoLevel} / ${node.xpForNextLevel} XP to level ${node.level + 1}`}
          </p>
        </div>
        <p className="mt-1.5 flex flex-wrap gap-x-4 text-xs text-ink-2">
          <span>
            Slots {node.children}/{node.slots}
          </span>
          <span>{plural(node.memoryCount, "memory", "memories")}</span>
        </p>
      </div>
      {node.kids.length > 0 && (
        <ul className="ml-3 mt-2 space-y-2 border-l border-border pl-3">
          {node.kids.map((k) => (
            <AgentItem key={k.id} node={k} selectedId={selectedId} />
          ))}
        </ul>
      )}
    </li>
  );
}

export function AgentTree({
  agents,
  selectedId,
}: {
  agents: AgentView[];
  selectedId?: string;
}) {
  const roots = toTree(agents);
  return (
    <Card aria-labelledby="tree-h">
      <CardHeader
        id="tree-h"
        title="Agent tree"
        subtitle={`${plural(agents.length, "active agent")}. Pick one to read its memory.`}
      />
      <CardBody>
        {roots.length === 0 ? (
          <EmptyState title="No agents yet">
            The Super Agent is created the first time you open this page.
          </EmptyState>
        ) : (
          <ul aria-label="Agents by hierarchy" className="space-y-2">
            {roots.map((r) => (
              <AgentItem key={r.id} node={r} selectedId={selectedId} />
            ))}
          </ul>
        )}
      </CardBody>
    </Card>
  );
}
