import type { Metadata } from "next";
import Link from "next/link";
import {
  Badge,
  ButtonLink,
  Card,
  CardBody,
  CardHeader,
  Metric,
  PageHeader,
  TableWrap,
  td,
  th,
} from "@/components/ui";
import { pct, plural } from "@/lib/format";
import { adminContext } from "@/server/context";
import { getResearchPerformance } from "@/services/agents/research-insights";

export const metadata: Metadata = { title: "Performance" };

function elapsed(seconds: number | null) {
  if (seconds === null) return "—";
  if (seconds < 1) return "<1 s";
  const total = Math.round(seconds);
  return total < 60 ? `${total} s` : `${Math.floor(total / 60)}m ${total % 60}s`;
}

export default async function PerformancePage() {
  const { db, actor } = await adminContext();
  const data = await getResearchPerformance(db, actor);
  const decided = data.completed + data.failed;
  return (
    <>
      <PageHeader
        eyebrow="Research operations"
        title="Performance"
        description="Track research outcomes across all assignments. Open an active agent to review its answers and approve a shared correction."
        actions={
          <ButtonLink href="/admin/reports" variant="secondary">
            View reports
          </ButtonLink>
        }
      />
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <Metric
          primary
          label="Completion rate"
          value={decided ? pct(data.completed / decided) : "—"}
          hint={`${data.completed} approved · ${data.failed} failed`}
        />
        <Metric
          label="Average run time"
          value={elapsed(data.averageSeconds)}
          hint="Worker runs that produced a report"
        />
        <Metric label="Awaiting review" value={data.review} hint="Assignments with a pending report" />
        <Metric
          label="Confirmed errors"
          value={data.errors}
          hint={`Across ${plural(data.answers, "research answer")}`}
        />
      </div>
      <Card className="my-6">
        <CardHeader
          title="Daily retirement simulation"
          action={<Badge tone="brand">Preview only</Badge>}
          subtitle="Research errors never retire agents. The specialist with the most confirmed errors would be replaced. Fewer completed answers break a tie."
        />
        <CardBody className="grid gap-3 md:grid-cols-2">
          {data.simulations.map(({ day, candidate }, index) => (
            <div key={day} className="rounded-lg border border-border bg-surface-2 p-4">
              <p className="text-xs font-semibold text-ink-2">
                {index === 0 ? "Today" : "Yesterday"} · {day} · Tashkent
              </p>
              {candidate ? (
                <>
                  <p className="mt-1 font-semibold text-ink wrap-anywhere">{candidate.name}</p>
                  <p className="text-sm text-ink-2">
                    {plural(candidate.errors, "confirmed error")} in {plural(candidate.tasks, "answer")}
                  </p>
                </>
              ) : (
                <p className="mt-1 text-sm text-ink">No specialist had a confirmed research error.</p>
              )}
            </div>
          ))}
        </CardBody>
      </Card>
      <h2 className="mb-1 text-xl font-semibold text-ink">Agent performance</h2>
      <p className="mb-4 text-sm text-ink-2">
        Answers and errors cover research only. XP and academy passes include all work.
      </p>
      <div className="pb-12">
        <TableWrap label="Agent performance">
          <table className="w-full">
            <thead className="border-b border-border">
              <tr>
                {["Agent", "Answers", "Confirmed errors", "Level", "XP", "Lessons passed"].map((label) => (
                  <th scope="col" key={label} className={th}>
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {data.team.length === 0 && (
                <tr>
                  <td className={td} colSpan={6}>
                    No agents have joined yet.
                  </td>
                </tr>
              )}
              {data.team.map((agent) => (
                <tr key={agent.id}>
                  <th scope="row" className={`${td} text-left`}>
                    {agent.status === "active" ? (
                      <Link
                        className="text-link hover:underline"
                        href={`/admin/agents/world?agent=${agent.id}#agent-details`}
                      >
                        {agent.name}
                      </Link>
                    ) : (
                      <>
                        {agent.name} <Badge>Retired</Badge>
                      </>
                    )}
                  </th>
                  <td className={td}>{agent.answers}</td>
                  <td className={td}>{agent.errors}</td>
                  <td className={td}>{agent.level}</td>
                  <td className={td}>{agent.xp}</td>
                  <td className={td}>
                    {agent.passed} / {data.lessons}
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
