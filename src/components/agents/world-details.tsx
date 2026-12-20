"use client";

import { BookOpen, ClipboardCheck, GraduationCap, History, Trophy } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Badge, Card, Eyebrow, ProgressBar, Select } from "@/components/ui";
import { progressInLevel } from "@/domain/agents/gamification";
import type { WorldAgent, WorldSnapshot } from "@/domain/agents/world";
import { formatDateTime, formatShortDate, plural } from "@/lib/format";
import { ReviewAnswer } from "./world-review";

const panes = [
  { name: "Tasks", icon: ClipboardCheck },
  { name: "Memory", icon: BookOpen },
  { name: "Academy", icon: GraduationCap },
] as const;
type Pane = (typeof panes)[number]["name"];
const inTashkent = (at: string) => formatDateTime(new Date(at), "Asia/Tashkent");

function Profile({ agent, day }: { agent: WorldAgent; day: string }) {
  const progress = progressInLevel(agent.xp);
  return (
    <div className="space-y-3">
      <p className="text-sm text-ink-2 [overflow-wrap:anywhere]">{agent.role}</p>
      <div className="flex flex-wrap items-center justify-between gap-1.5 text-sm">
        <span className="inline-flex items-center gap-1.5 font-semibold text-brand">
          <Trophy aria-hidden size={16} /> Level {agent.level}
        </span>
        <span className="tabular text-xs text-ink-2">{agent.xp} XP · {progress.isMax ? "Max level" : `${progress.xpForNextLevel - progress.xpIntoLevel} to next level`}</span>
      </div>
      <ProgressBar label="Progress to next level" value={progress.isMax ? 1 : progress.xpIntoLevel} max={progress.isMax ? 1 : progress.xpForNextLevel} />
      <div className="rounded-xl bg-surface-2 p-3">
        <p className="mb-2 text-xs text-ink-2">{formatShortDate(day)} · Tashkent</p>
        <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
          <span><strong className="text-lg tabular-nums">{agent.tasks}</strong> completed</span>
          <span className={agent.errors > 0 ? "text-risk" : undefined}>
            <strong className="text-lg tabular-nums">{agent.errors}</strong> confirmed {agent.errors === 1 ? "error" : "errors"}
          </span>
        </div>
      </div>
    </div>
  );
}

function Tasks({ tasks, refresh }: { tasks: WorldSnapshot["detail"]["tasks"]; refresh: () => void }) {
  const [sharedId, setSharedId] = useState<string>();
  return (
    <>
      {tasks.length === 0 && <p className="text-ink-2">Completed answers will appear here for review.</p>}
      {sharedId && <p role="status" className="mb-2 text-good">Lesson shared</p>}
      <ol className="divide-y divide-border">
        {tasks.map((task) => (
          <li key={task.id} className="space-y-2 py-3 first:pt-0">
            <div className="flex flex-wrap items-center gap-2">
              <time dateTime={task.at} className="text-xs text-ink-2">{inTashkent(task.at)}</time>
              {task.error && <Badge tone="risk">Confirmed error</Badge>}
            </div>
            {task.assignment && (
              <Link href={`/admin/tasks?q=${task.assignment.id}`} prefetch={false}
                className="block font-semibold text-link [overflow-wrap:anywhere] hover:underline">
                {task.assignment.title}
              </Link>
            )}
            <p className="max-h-36 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]">
              {task.answer ?? "Answer unavailable"}
            </p>
            {task.error ? (
              <p className="text-xs text-ink-2 [overflow-wrap:anywhere]">{task.error}</p>
            ) : task.answer && sharedId !== task.id ? (
              <ReviewAnswer task={task} onSaved={() => { setSharedId(task.id); refresh(); }} />
            ) : null}
          </li>
        ))}
      </ol>
    </>
  );
}

function Memories({ memories }: { memories: WorldSnapshot["detail"]["memories"] }) {
  if (!memories.length) return <p className="text-ink-2">No recent memories here yet.</p>;
  return (
    <ul className="divide-y divide-border">
      {memories.map((memory, i) => (
        <li key={i} className="space-y-1.5 py-3 first:pt-0">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={memory.kind === "lesson" ? "brand" : "neutral"}>{memory.kind}</Badge>
            <time dateTime={memory.at} className="text-xs text-ink-2">{inTashkent(memory.at)}</time>
          </div>
          <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{memory.content}</p>
        </li>
      ))}
    </ul>
  );
}

export function WorldDetails({ world, selectedId, onSelect, refresh }: {
  world: WorldSnapshot;
  selectedId: string;
  onSelect: (id: string) => void;
  refresh: () => void;
}) {
  const [pane, setPane] = useState<Pane>("Tasks");
  const agent = world.agents.find((a) => a.id === selectedId);
  const archive = world.reviews.find((r) => r.retiredId === selectedId);
  const { detail } = world;

  return (
    <Card id="agent-details" aria-label="Agent details" className="min-w-0 scroll-mt-4">
      <div className="space-y-3 p-4 sm:p-5">
        <div className="flex items-center justify-between gap-2">
          <Eyebrow>Agent details</Eyebrow>
          <Badge tone={!agent ? "warn" : agent.state === "idle" ? "neutral" : "good"} className="capitalize">
            {agent?.state ?? "Archived"}
          </Badge>
        </div>
        <Select aria-label="Inspect agent" value={selectedId} className="font-semibold"
          onChange={(e) => onSelect(e.target.value)}>
          {!agent && <option value={selectedId}>{archive?.retiredName ?? "Archived agent"} · archived</option>}
          {world.agents.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}{world.agents.some((b) => a.id !== b.id && a.name === b.name) ? ` · ${a.id.slice(0, 6)}` : ""}
            </option>
          ))}
        </Select>
        {agent ? <Profile agent={agent} day={world.day} /> : (
          <p className="flex items-center gap-2 text-sm text-ink-2">
            <History aria-hidden size={16} />
            {archive ? `Retired after ${formatShortDate(archive.day)} · ${plural(archive.errors, "error")}` : "Archived history"}
          </p>
        )}
      </div>
      <div className="flex border-b border-border px-2" aria-label="Detail views" role="group">
        {panes.map(({ name, icon: Icon }) => (
          <button key={name} type="button" aria-pressed={pane === name} onClick={() => setPane(name)}
            className="flex min-h-11 flex-1 items-center justify-center gap-1 border-b-2 border-transparent text-sm font-semibold text-ink-2 hover:text-ink aria-pressed:border-brand aria-pressed:text-brand">
            <Icon aria-hidden className="hidden sm:block" size={15} /> {name}
          </button>
        ))}
      </div>
      <div key={selectedId} className="max-h-80 overflow-y-auto p-4 text-sm sm:p-5" tabIndex={0}>
        {detail.agentId !== selectedId ? <p role="status">Loading agent details…</p> : (
          <>
            {pane === "Tasks" && <Tasks tasks={detail.tasks} refresh={refresh} />}
            {pane === "Memory" && <Memories memories={detail.memories} />}
            {pane === "Academy" && (
              <>
                {agent && (
                  <div className="mb-4 space-y-2">
                    <strong>{agent.passed} passed · {plural(world.lessonCount, "shared lesson")}</strong>
                    <ProgressBar value={agent.passed} max={world.lessonCount} label="Academy progress" />
                    <p className="text-ink-2">
                      One test per task. A pass earns 5 XP once per lesson. Missed questions return to the queue.
                    </p>
                  </div>
                )}
                <h3 className="mb-2 font-semibold">Recent shared lessons</h3>
                <Memories memories={detail.memories.filter((m) => m.source === "academy")} />
              </>
            )}
          </>
        )}
      </div>
    </Card>
  );
}
