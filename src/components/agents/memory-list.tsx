import { Badge, Card, CardBody, CardHeader, EmptyState } from "@/components/ui";
import { formatDateTime } from "@/lib/format";
import type { AgentMemoryView } from "@/services/agents/api-types";

export function MemoryList({
  agentName,
  memories,
  timeZone,
}: {
  agentName: string | null;
  memories: AgentMemoryView[];
  timeZone: string;
}) {
  return (
    <Card id="memory" aria-labelledby="memory-h" className="scroll-mt-4">
      <CardHeader
        id="memory-h"
        title={agentName ? `Memory: ${agentName}` : "Memory"}
        subtitle="What this agent has learned, newest first."
      />
      <CardBody>
        {!agentName ? (
          <p className="text-sm text-ink-2">
            Choose an agent in the tree to read its memory.
          </p>
        ) : memories.length === 0 ? (
          <EmptyState title="Nothing remembered yet">
            Memories appear as {agentName} handles tasks.
          </EmptyState>
        ) : (
          <ul className="space-y-3">
            {memories.map((m, i) => (
              <li
                key={i}
                className="rounded-lg border border-border bg-surface-2/40 p-3"
              >
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-2">
                  <Badge tone={m.kind === "lesson" ? "brand" : "neutral"}>
                    {m.kind}
                  </Badge>
                  <span>Importance {m.importance}/5</span>
                  <span>· {m.source}</span>
                  {m.compactedFrom && m.compactedFrom > 0 ? (
                    <span>· compacted from {m.compactedFrom}</span>
                  ) : null}
                  <time dateTime={m.createdAt}>
                    · {formatDateTime(new Date(m.createdAt), timeZone)}
                  </time>
                </p>
                <p className="mt-1.5 whitespace-pre-wrap break-words text-sm text-ink">
                  {m.content}
                </p>
              </li>
            ))}
          </ul>
        )}
      </CardBody>
    </Card>
  );
}
