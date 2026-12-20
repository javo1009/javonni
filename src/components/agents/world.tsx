"use client";

import { Activity, Archive, ArrowUpRight, Clock3, Users, Zap } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { Badge, Card, CardBody, CardHeader, Eyebrow } from "@/components/ui";
import type { WorldEvent, WorldSnapshot } from "@/domain/agents/world";
import { formatShortDate, plural } from "@/lib/format";
import { Office } from "./office";
import { WorldDetails } from "./world-details";

const clock = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Tashkent", timeStyle: "medium" });

const activity: Record<WorldEvent["kind"], string> = {
  reading: "recalled memories",
  working: "started working",
  studying: "started an academy test",
  delegating: "delegated a task",
  completed: "completed a task",
  interrupted: "couldn’t finish a task",
  passed: "passed a test · +5 XP",
  retry: "will retry a test",
  spawned: "joined the office",
  retired: "moved to the archive",
  lesson: "shared a lesson",
  error: "had a confirmed error",
};

function useLiveOffice(initial: WorldSnapshot, selectedId: string) {
  const [world, setWorld] = useState(initial);
  const [status, setStatus] = useState<"Live" | "Reconnecting" | "Signed out">("Live");
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let loading = false;
    async function poll() {
      if (loading || document.hidden) return;
      clearTimeout(timer);
      loading = true;
      let retry = true;
      try {
        const response = await fetch(`/api/admin/agents/world?agent=${encodeURIComponent(selectedId)}`, {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
          cache: "no-store",
        });
        if (response.status === 401 || response.status === 403) {
          setStatus("Signed out");
          retry = false;
          return;
        }
        if (!response.ok) throw new Error("Unable to fetch the office");
        const latest: WorldSnapshot = await response.json();
        if (!controller.signal.aborted) {
          setWorld(latest);
          setStatus("Live");
        }
      } catch {
        if (!controller.signal.aborted) setStatus("Reconnecting");
      } finally {
        loading = false;
        if (retry && !controller.signal.aborted) timer = setTimeout(poll, 2000);
      }
    }

    void poll();
    document.addEventListener("visibilitychange", poll);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [selectedId, revision]);

  return { world, status, refresh: () => setRevision((n) => n + 1) };
}

type SelectAgent = (id: string) => void;

function ActivityFeed({ world, onSelect }: { world: WorldSnapshot; onSelect: SelectAgent }) {
  return (
    <section aria-label="Activity feed" className="px-4 py-3 sm:px-5">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-semibold">
          <Activity aria-hidden size={17} className="text-brand" /> Activity feed
        </h2>
        <span className="text-xs text-ink-2">Tashkent time</span>
      </div>
      {world.events.length === 0 ? (
        <p className="py-3 text-sm text-ink-2">Send a message to see the team at work.</p>
      ) : (
        <ol className="max-h-40 overflow-y-auto text-sm" tabIndex={0}>
          {world.events.map((event) => {
            const target = world.agents.find((agent) => agent.id === event.targetId);
            return (
              <li key={event.id} className="flex items-baseline gap-3 border-b border-border/70 py-2 last:border-none">
                <time dateTime={event.at} className="shrink-0 font-mono text-xs text-ink-2">
                  {clock.format(new Date(event.at))}
                </time>
                <span className="min-w-0 text-ink-2 [overflow-wrap:anywhere]">
                  <button className="text-left font-semibold text-link hover:underline" onClick={() => onSelect(event.agentId)}>
                    {event.name}
                  </button>{" "}
                  <span className={event.kind === "error" ? "text-risk" : undefined}>{activity[event.kind]}</span>
                  {event.kind === "delegating" && target && <> to <strong>{target.name}</strong></>}
                  {event.assignment && <> · {event.assignment.title}</>}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

function Reviews({ world, onSelect }: { world: WorldSnapshot; onSelect: SelectAgent }) {
  return (
    <Card aria-labelledby="daily-heading">
      <CardHeader id="daily-heading" title="Daily reviews" action={<Archive aria-hidden className="text-brand" size={20} />} />
      <CardBody className="space-y-3 text-sm">
        <p className="flex items-center gap-2 font-medium">
          <Clock3 aria-hidden size={16} /> Midnight in Tashkent
        </p>
        <p className="text-ink-2">
          The specialist with the most confirmed errors in chat and weekly work retires. A successor inherits the shared lessons.
          Everyone stays on error-free days. Queued research only affects the{" "}
          <Link href="/admin/performance" className="text-link underline">retirement simulation</Link>.
        </p>
        {world.reviews.length === 0 ? (
          <p className="border-t border-border pt-3 text-ink-2">No daily reviews yet.</p>
        ) : (
          <ul className="max-h-64 divide-y divide-border overflow-y-auto" tabIndex={0}>
            {world.reviews.map((review) => (
              <li key={review.day} className="flex items-baseline gap-3 py-3">
                <time dateTime={review.day} className="shrink-0 text-xs text-ink-2">{formatShortDate(review.day)}</time>
                {review.retiredId ? (
                  <div className="min-w-0">
                    <button className="text-left font-semibold text-link [overflow-wrap:anywhere] hover:underline"
                      onClick={() => review.retiredId && onSelect(review.retiredId)}>
                      {review.retiredName} · archived <ArrowUpRight aria-hidden size={14} className="inline" />
                    </button>
                    <p className="mt-1 text-xs text-ink-2">{plural(review.errors, "error")} · {plural(review.tasks, "task")}</p>
                    {review.successorId && (
                      <button className="mt-1 text-link hover:underline" onClick={() => review.successorId && onSelect(review.successorId)}>
                        Inspect successor
                      </button>
                    )}
                  </div>
                ) : <span>No retirements</span>}
              </li>
            ))}
          </ul>
        )}
      </CardBody>
    </Card>
  );
}

export function World({ initial, demo, children }: { initial: WorldSnapshot; demo: boolean; children: ReactNode }) {
  const [selectedId, setSelectedId] = useState(initial.detail.agentId);
  const { world, status, refresh } = useLiveOffice(initial, selectedId);
  const working = world.agents.filter((agent) => agent.state !== "idle").length;

  function inspect(id: string) {
    setSelectedId(id);
    document.getElementById("agent-details")?.scrollIntoView({ block: "nearest" });
  }

  if (status === "Signed out") {
    return <a href="/login" className="text-link underline">Sign in as an admin to continue.</a>;
  }

  return (
    <div className="grid items-start gap-5 pb-8 lg:grid-cols-[minmax(0,2fr)_minmax(20rem,1fr)]">
      <Card className="min-w-0 overflow-hidden" aria-label="Live office">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-5">
          <div className="flex items-center gap-2">
            <Eyebrow>Office</Eyebrow>
            <Badge role="status" tone={status === "Live" ? "good" : "warn"}>
              <span className="size-1.5 rounded-full bg-current" />
              {status}
            </Badge>
          </div>
          <div className="flex gap-4 text-sm font-medium text-ink-2">
            <span className="inline-flex items-center gap-1.5"><Users aria-hidden size={16} />{plural(world.agents.length, "agent")}</span>
            <span className="inline-flex items-center gap-1.5"><Zap aria-hidden size={16} className="text-warn" />{working} working</span>
          </div>
        </div>
        {world.assignment && (
          <div className="space-y-1 border-t border-border bg-surface-2 px-4 py-3 text-sm sm:px-5">
            <Eyebrow>Research in progress</Eyebrow>
            <Link href={`/admin/tasks?q=${world.assignment.id}`}
              className="font-semibold text-link [overflow-wrap:anywhere] hover:underline">
              {world.assignment.title} <ArrowUpRight aria-hidden size={14} className="inline" />
            </Link>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-2">
              {world.agents.filter((a) => a.assignmentId === world.assignment?.id).map((agent) => (
                <button key={agent.id} onClick={() => inspect(agent.id)}
                  className="text-left [overflow-wrap:anywhere] hover:underline">
                  <strong>{agent.name}</strong> · {agent.state}
                </button>
              ))}
            </div>
          </div>
        )}
        <Office agents={world.agents} events={world.events} selectedId={selectedId} onSelect={inspect} />
        <ActivityFeed world={world} onSelect={inspect} />
      </Card>
      <WorldDetails world={world} selectedId={selectedId} onSelect={setSelectedId} refresh={refresh} />
      <div className="min-w-0 space-y-3">
        {demo && (
          <p className="text-sm text-ink-2">
            <Badge tone="brand" className="mr-2">Demo</Badge>
            Send <code className="font-semibold text-ink">/spawn Analyst</code> to watch a specialist join the office.
          </p>
        )}
        {children}
      </div>
      <Reviews world={world} onSelect={inspect} />
    </div>
  );
}
