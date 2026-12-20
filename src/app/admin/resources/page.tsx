import type { Metadata } from "next";
import Link from "next/link";
import {
  ButtonLink,
  Card,
  CardBody,
  CardHeader,
  Metric,
  PageHeader,
  StatusPill,
  TableWrap,
  td,
  th,
} from "@/components/ui";
import { ASSIGNMENT_LIMIT, DAILY_LIMIT } from "@/domain/agents/research";
import { formatDateTime } from "@/lib/format";
import { adminContext } from "@/server/context";
import { getResearchResources } from "@/services/agents/research-insights";
import { AutoRefresh } from "@/components/agents/auto-refresh";

export const metadata: Metadata = { title: "Resources" };

const workerLabels: Record<string, string> = {
  running: "Running",
  ready: "Ready",
  offline: "Unavailable",
  budget: "Paused for budget",
  stopped: "Stopped",
};

export default async function ResourcesPage() {
  const { db, actor } = await adminContext();
  const { worker, calls, tokens, remaining, day } = await getResearchResources(db, actor);
  const stopped = !worker || worker.status === "stopped" || worker.stale;
  const ready = !stopped && (worker.status === "running" || worker.status === "ready");
  const label = !worker
    ? "No heartbeat"
    : worker.stale && worker.status !== "stopped"
      ? "Heartbeat lost"
      : (workerLabels[worker.status] ?? worker.status);
  return (
    <>
      <AutoRefresh interval={10_000} />
      <PageHeader
        eyebrow={`Research operations · ${day} · Tashkent`}
        title="Resources"
        description={`One assignment runs at a time. Each assignment can use up to ${ASSIGNMENT_LIMIT} calls across all attempts and revisions. The daily allowance resets at midnight in Tashkent.`}
        actions={
          <ButtonLink href="/admin/tasks" variant="secondary">
            View tasks
          </ButtonLink>
        }
      />
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <Metric
          primary
          label="Calls used today"
          value={calls.length}
          unit={`of ${DAILY_LIMIT}`}
          meter={calls.length / DAILY_LIMIT}
        />
        <Metric
          label="Calls remaining"
          value={remaining}
          hint={
            remaining ? "Includes all provider attempts in the daily limit" : "Research resumes after midnight"
          }
        />
        <Metric
          label="Reported tokens"
          value={tokens.reported.toLocaleString("en-US")}
          hint="Provider totals for input and output"
        />
        <Metric
          label="Estimated tokens"
          value={tokens.estimated.toLocaleString("en-US")}
          hint="Calls without a provider token count"
        />
      </div>
      <Card className="my-6">
        <CardHeader title="Local worker" action={<StatusPill label={label} tone={ready ? "good" : "warn"} />} />
        <CardBody className="space-y-2 text-sm text-ink-2">
          {worker && (
            <p className="font-semibold text-ink">
              {worker.mode === "offline-demo" ? "Offline demo" : "Codex CLI"} · Last heartbeat{" "}
              {formatDateTime(worker.updatedAt, "Asia/Tashkent")} Tashkent
            </p>
          )}
          {!stopped && <p>{worker.detail}</p>}
          {stopped && (
            <p>
              Run <code className="text-ink">npm run agents:worker</code> on the host and leave the process
              running.
            </p>
          )}
          <p>Updates every ten seconds while this tab is visible.</p>
        </CardBody>
      </Card>
      <h2 className="mb-1 text-xl font-semibold text-ink">Provider attempts</h2>
      <p className="mb-4 text-sm text-ink-2">
        Every reservation counts, including failures and retries. All times are in Tashkent.
      </p>
      <div className="pb-12">
        <TableWrap label="Provider attempts">
          <table className="w-full">
            <thead className="border-b border-border">
              <tr>
                {["Reserved", "Assignment", "Stage", "Provider", "Status", "Input", "Output", "Usage"].map(
                  (label) => (
                    <th scope="col" key={label} className={th}>
                      {label}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {calls.length === 0 && (
                <tr>
                  <td className={td} colSpan={8}>
                    No calls reserved today.
                  </td>
                </tr>
              )}
              {calls.map((call) => (
                <tr key={call.id}>
                  <td className={`${td} whitespace-nowrap`}>{formatDateTime(call.at, "Asia/Tashkent")}</td>
                  <td className={td}>
                    <Link
                      className="text-link hover:underline wrap-anywhere"
                      href={`/admin/tasks?q=${call.assignmentId}`}
                    >
                      {call.title}
                    </Link>
                  </td>
                  <td className={td}>{call.stage}</td>
                  <td className={td}>
                    {call.provider}
                    {call.model && <p className="text-xs text-ink-2">{call.model}</p>}
                  </td>
                  <td className={td}>
                    <StatusPill
                      tone={call.status === "failed" ? "risk" : call.status === "success" ? "good" : "neutral"}
                      label={call.status}
                    />
                  </td>
                  <td className={td}>{call.input || "—"}</td>
                  <td className={td}>{call.output || "—"}</td>
                  <td className={td}>
                    {call.input + call.output === 0 ? "—" : call.estimated ? "Estimated" : "Reported"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      </div>
    </>
  );
}
