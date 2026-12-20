import { ArrowLeft, ArrowUpRight, Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AutoRefresh } from "@/components/agents/auto-refresh";
import { Badge, Banner, ButtonLink, Card, CardBody, CardHeader, PageHeader, ProgressBar } from "@/components/ui";
import { ASSIGNMENT_LIMIT, assignmentStatuses, type AssignmentStatus } from "@/domain/agents/research";
import { formatDateTime } from "@/lib/format";
import { adminContext } from "@/server/context";
import { getAssignment, getAssignmentBoard } from "@/services/agents/assignments";
import { NewTask, TaskControls } from "./task-controls";

export const metadata: Metadata = { title: "Task Center" };

const lanes: Record<AssignmentStatus, { label: string; tone: "brand" | "good" | "neutral" | "risk" | "warn" }> = {
  backlog: { label: "Backlog", tone: "neutral" },
  queued: { label: "Queued", tone: "brand" },
  running: { label: "Running", tone: "brand" },
  review: { label: "Review", tone: "warn" },
  completed: { label: "Completed", tone: "good" },
  failed: { label: "Failed", tone: "risk" },
  cancelled: { label: "Cancelled", tone: "neutral" },
};
const priorities = ["", "Low", "Normal", "High"];
const back = (
  <ButtonLink href="/admin/tasks" variant="secondary">
    <ArrowLeft aria-hidden size={16} />
    Task board
  </ButtonLink>
);

function Board({ rows, timeZone }: { rows: Awaited<ReturnType<typeof getAssignmentBoard>>; timeZone: string }) {
  function lane(status: AssignmentStatus) {
    const items = rows.filter((r) => r.status === status);
    const { label, tone } = lanes[status];
    return (
      <section
        key={status}
        aria-label={label}
        className="min-w-0 rounded-xl border border-border bg-surface-2/60 p-3"
      >
        <h2 className="mb-3 flex items-center justify-between gap-2 px-1 font-semibold">
          {label} <Badge tone={tone}>{items.length}</Badge>
        </h2>
        {!items.length && (
          <p className="rounded-lg border border-dashed border-border-strong p-5 text-center text-sm text-ink-2">
            No tasks
          </p>
        )}
        <ul className="max-h-[60vh] space-y-3 overflow-y-auto">
          {items.map((task) => (
            <li key={task.id}>
              <Link
                href={"/admin/tasks?q=" + task.id}
                aria-label={task.title}
                prefetch={false}
                className="block space-y-3 rounded-lg border border-border bg-surface p-4 hover:border-brand focus-visible:-outline-offset-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <Badge tone={task.priority === 3 ? "warn" : "neutral"}>{priorities[task.priority]}</Badge>
                  <ArrowUpRight aria-hidden size={16} className="text-ink-2" />
                </div>
                <h3 className="font-semibold leading-snug [overflow-wrap:anywhere]">{task.title}</h3>
                <div className="flex justify-between gap-2 text-xs text-ink-2">
                  <span className="truncate">{task.repository || "Pasted text"}</span>
                  <time className="shrink-0" dateTime={task.createdAt.toISOString()}>
                    {formatDateTime(task.createdAt, timeZone)}
                  </time>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      </section>
    );
  }

  return (
    <>
      <AutoRefresh />
      <PageHeader
        eyebrow="Research operations"
        title="Task Center"
        description="Save work in the backlog or queue it for the local worker. Higher priorities run first, then the oldest task."
        actions={
          <>
            <ButtonLink variant="secondary" href="/admin/resources">
              Worker status
            </ButtonLink>
            <ButtonLink href="/admin/tasks?new=1">
              <Plus aria-hidden size={18} />
              New task
            </ButtonLink>
          </>
        }
      />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{assignmentStatuses.slice(0, 4).map(lane)}</div>
      <div className="mt-6 grid gap-3 border-t border-border pt-6 pb-10 md:grid-cols-3">
        {assignmentStatuses.slice(4).map(lane)}
      </div>
    </>
  );
}

type Detail = NonNullable<Awaited<ReturnType<typeof getAssignment>>>;

function TaskDetail({ detail, timeZone }: { detail: Detail; timeZone: string }) {
  const { task, attempts, calls, report } = detail;
  const { label, tone } = lanes[task.status];
  const live =
    task.status === "queued" || task.status === "running" || attempts.some((a) => a.outcome === "running");
  return (
    <>
      {live && <AutoRefresh />}
      <PageHeader
        eyebrow="Task Center"
        title={<span className="[overflow-wrap:anywhere]">{task.title}</span>}
        description={priorities[task.priority] + " priority · Created " + formatDateTime(task.createdAt, timeZone)}
        actions={back}
      />
      <div className="grid items-start gap-5 pb-10 [overflow-wrap:anywhere] lg:grid-cols-[minmax(0,2fr)_minmax(18rem,1fr)]">
        <Card className="lg:col-start-2 lg:row-span-2">
          <CardHeader title="Task status" action={<Badge tone={tone}>{label}</Badge>} />
          <CardBody className="space-y-4">
            <div className="space-y-2">
              <p className="text-sm text-ink-2">
                {calls.length} of {ASSIGNMENT_LIMIT} provider calls used
              </p>
              <ProgressBar value={calls.length} max={ASSIGNMENT_LIMIT} label="Task call allowance" />
            </div>
            {task.status === "queued" && (
              <p className="text-sm text-ink-2">
                You can close this page. Check{" "}
                <Link className="text-link underline" href="/admin/resources">
                  worker availability
                </Link>{" "}
                if the task stays queued.
              </p>
            )}
            {task.error && (
              <Banner title="Worker message" tone="warn">
                {task.error}
              </Banner>
            )}
            <TaskControls
              key={task.id + task.status + report?.id}
              id={task.id}
              status={task.status}
              priority={task.priority}
              reportId={report?.id}
              used={calls.length}
            />
          </CardBody>
        </Card>
        <Card className="lg:col-start-1 lg:row-start-1">
          <CardHeader title="Research brief" />
          <CardBody className="space-y-4 text-sm">
            <p className="whitespace-pre-wrap">{task.instructions}</p>
            <div>
              <h3 className="mb-1 font-semibold">Acceptance criteria</h3>
              <p className="whitespace-pre-wrap">{task.criteria}</p>
            </div>
            {task.feedback && (
              <Banner title="Revision notes" tone="brand">
                {task.feedback}
              </Banner>
            )}
            {task.repository && <p>GitHub README · {task.repository}</p>}
            {task.referenceText && (
              <details className="border-t border-border pt-3">
                <summary className="cursor-pointer font-medium text-link">Reference text</summary>
                <p className="mt-3 max-h-64 overflow-auto whitespace-pre-wrap">{task.referenceText}</p>
              </details>
            )}
            {report && (
              <div className="border-t border-border pt-4">
                <h3 className="mb-2 font-semibold">Latest report summary</h3>
                <p>{report.body.summary}</p>
              </div>
            )}
          </CardBody>
        </Card>
        <Card className="lg:col-start-1">
          <CardHeader title="Execution history" />
          <CardBody className="text-sm">
            {!attempts.length && <p className="text-ink-2">No attempts yet.</p>}
            <ol className="divide-y divide-border">
              {attempts.map((attempt, index) => (
                <li key={attempt.id} className="space-y-2 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <strong>
                      Attempt {attempts.length - index} · {attempt.outcome}
                    </strong>
                    <span className="text-ink-2">
                      {formatDateTime(attempt.startedAt, timeZone)}
                      {attempt.finishedAt && " – " + formatDateTime(attempt.finishedAt, timeZone)}
                    </span>
                  </div>
                  {attempt.error && <p className="text-warn">{attempt.error}</p>}
                  <ul className="space-y-1 text-ink-2">
                    {calls
                      .filter((c) => c.attemptId === attempt.id)
                      .map((c) => (
                        <li key={c.id}>
                          {c.stage} · {c.status}
                        </li>
                      ))}
                  </ul>
                </li>
              ))}
            </ol>
          </CardBody>
        </Card>
      </div>
    </>
  );
}

export default async function TasksPage({ searchParams }: PageProps<"/admin/tasks">) {
  const { db, actor, user } = await adminContext();
  const params = await searchParams;
  if (params.new === "1") {
    return (
      <>
        <PageHeader eyebrow="Task Center" title="New task" actions={back} />
        <NewTask />
      </>
    );
  }
  if (typeof params.q === "string" && params.q) {
    const detail = await getAssignment(db, actor, params.q);
    if (!detail) notFound();
    return <TaskDetail detail={detail} timeZone={user.timezone} />;
  }
  return <Board rows={await getAssignmentBoard(db, actor)} timeZone={user.timezone} />;
}
