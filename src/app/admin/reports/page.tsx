import type { Metadata } from "next";
import Form from "next/form";
import Link from "next/link";
import {
  Badge,
  Button,
  ButtonLink,
  Card,
  CardBody,
  CardHeader,
  EmptyState,
  Eyebrow,
  Input,
  PageHeader,
} from "@/components/ui";
import { formatDateTime, plural } from "@/lib/format";
import { adminContext } from "@/server/context";
import { getResearchReports } from "@/services/agents/research-insights";

export const metadata: Metadata = { title: "Reports" };

type Entry = NonNullable<Awaited<ReturnType<typeof getResearchReports>>["current"]>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function ReportsPage({ searchParams }: PageProps<"/admin/reports">) {
  const { actor, db, user } = await adminContext();
  const params = await searchParams;
  const { q, current, list, page, hasMore } = await getResearchReports(
    db,
    actor,
    one(params.q) ?? "",
    Number(one(params.page)),
    one(params.id),
  );
  const href = (page: number, id?: string) => {
    const query = new URLSearchParams();
    if (q) query.set("q", q);
    if (page > 1) query.set("page", String(page));
    if (id) query.set("id", id);
    return "/admin/reports?" + query.toString() + (id ? "#report" : "");
  };
  return (
    <>
      <PageHeader
        eyebrow="Research archive"
        title="Reports"
        description="Compare findings with the original sources and track each review decision."
      />
      <Form action="/admin/reports" role="search" className="mb-5 flex flex-wrap items-center gap-3">
        <Input
          key={q}
          className="min-w-40 flex-1"
          type="search"
          name="q"
          aria-label="Search reports"
          placeholder="Search titles, report text or assignment ID"
          maxLength={200}
          defaultValue={q}
        />
        <Button type="submit">Search</Button>
        {q && (
          <ButtonLink href="/admin/reports" variant="ghost">
            Clear
          </ButtonLink>
        )}
      </Form>
      <div className="grid items-start gap-5 pb-12 lg:grid-cols-[18rem_minmax(0,1fr)]">
        <nav aria-label="Report results" className="space-y-3">
          {list.length > 0 && (
            <Card className="divide-y divide-border overflow-hidden">
              {list.map((row) => (
                <Link
                  key={row.id}
                  href={href(page, row.id)}
                  aria-current={current?.id === row.id ? "page" : undefined}
                  className="block p-4 hover:bg-surface-2 aria-[current=page]:border-l-4 aria-[current=page]:border-l-brand aria-[current=page]:bg-brand-soft"
                >
                  <span className="block font-semibold text-ink wrap-anywhere">{row.title}</span>
                  <span className="mt-2 flex items-center justify-between gap-2 text-xs text-ink-2">
                    {row.at && formatDateTime(row.at, user.timezone)}
                    <Badge className="capitalize">{row.status}</Badge>
                  </span>
                </Link>
              ))}
            </Card>
          )}
          {(page > 1 || hasMore) && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              {page > 1 && (
                <ButtonLink href={href(page - 1)} size="sm" variant="secondary">
                  Previous
                </ButtonLink>
              )}
              <span className="text-sm text-ink-2">Page {page}</span>
              {hasMore && (
                <ButtonLink href={href(page + 1)} size="sm" variant="secondary">
                  Next
                </ButtonLink>
              )}
            </div>
          )}
        </nav>
        {current ? (
          <Report entry={current} zone={user.timezone} />
        ) : (
          <EmptyState
            title={q || page > 1 ? "No matching reports" : "No reports yet"}
            action={
              q || page > 1 ? (
                <ButtonLink href="/admin/reports">All reports</ButtonLink>
              ) : (
                <ButtonLink href="/admin/tasks">Open tasks</ButtonLink>
              )
            }
          >
            {q || page > 1
              ? "Try a different title or phrase."
              : "Queue a research assignment to get your first report."}
          </EmptyState>
        )}
      </div>
    </>
  );
}

function Report({ entry, zone }: { entry: Entry; zone: string }) {
  const { reports, events, sources } = entry;
  return (
    <article key={entry.id} id="report" className="scroll-mt-4 space-y-5 text-ink wrap-anywhere">
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-border p-5">
          <div className="min-w-0 flex-1 basis-56">
            <Eyebrow>Research report</Eyebrow>
            <h2 className="mt-1 text-2xl font-semibold tracking-tight">{entry.title}</h2>
          </div>
          <ButtonLink
            href={`/admin/tasks?q=${entry.id}`}
            variant={entry.status === "review" ? "primary" : "secondary"}
          >
            {entry.status === "review" ? "Review task" : "View task"}
          </ButtonLink>
        </div>
        <div className="divide-y divide-border">
          {reports.map(({ report }, index) => (
            <details key={report.id} className="p-5" open={index === 0}>
              <summary className="cursor-pointer text-sm font-semibold text-ink-2">
                Version {reports.length - index} · {formatDateTime(report.createdAt, zone)}
              </summary>
              <div className="mt-5 space-y-6 leading-relaxed">
                <div>
                  <h3 className="mb-2 text-lg font-semibold">Executive summary</h3>
                  <p className="whitespace-pre-wrap">{report.body.summary}</p>
                </div>
                <div>
                  <h3 className="mb-2 text-lg font-semibold">Key findings</h3>
                  <ol className="list-decimal space-y-4 pl-5 marker:text-ink-3">
                    {report.body.findings.map((finding, i) => (
                      <li key={i}>
                        {finding.text}
                        <blockquote className="mt-2 border-l-2 border-brand bg-surface-2 px-4 py-3 text-sm text-ink-2">
                          “{finding.quote}”{" "}
                          <a href={`#source-${finding.sourceId}`} className="font-semibold text-link underline">
                            [{finding.sourceId}]
                          </a>
                        </blockquote>
                      </li>
                    ))}
                  </ol>
                </div>
                <div className="grid gap-5 sm:grid-cols-2">
                  <Points title="Risks and uncertainties" items={report.body.risks} />
                  <Points title="Recommendations" items={report.body.recommendations} />
                </div>
              </div>
            </details>
          ))}
        </div>
        <CardBody className="border-t border-border pt-5">
          <h3 className="mb-3 text-lg font-semibold">References</h3>
          {sources.map((source) => (
            <div
              key={source.id}
              id={`source-${source.sourceId}`}
              className="mb-2 scroll-mt-4 rounded-lg border border-border p-3 text-sm target:border-brand"
            >
              <strong>
                [{source.sourceId}] {source.title}
              </strong>
              {source.url && (
                <a className="ml-2 text-link underline" href={source.url} target="_blank" rel="noreferrer">
                  Open GitHub
                </a>
              )}
              <details className="mt-1 text-ink-2">
                <summary className="cursor-pointer">
                  Source snapshot · {formatDateTime(source.createdAt, zone)}
                </summary>
                <p className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap">{source.content}</p>
              </details>
            </div>
          ))}
        </CardBody>
      </Card>
      <div className="grid items-start gap-5 xl:grid-cols-2">
        <Card>
          <CardHeader title="Approval history" />
          <CardBody className="divide-y divide-border text-sm">
            {reports.map(({ report, reviewer }, index) => (
              <div key={report.id} className="space-y-1 py-2">
                <p className="flex flex-wrap items-center justify-between gap-2 font-medium">
                  Version {reports.length - index}
                  <Badge tone={report.decision === "approved" ? "good" : report.decision ? "warn" : "neutral"}>
                    {report.decision === "approved"
                      ? "Approved"
                      : report.decision
                        ? "Revision requested"
                        : "No decision"}
                  </Badge>
                </p>
                {report.reviewedAt && (
                  <p className="text-xs text-ink-2">
                    {reviewer ?? "Administrator"} · {formatDateTime(report.reviewedAt, zone)}
                  </p>
                )}
                {report.feedback && <p className="whitespace-pre-wrap text-ink-2">{report.feedback}</p>}
              </div>
            ))}
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Execution history" subtitle={plural(events.length, "event")} />
          <CardBody>
            <ol className="max-h-80 divide-y divide-border overflow-y-auto text-sm">
              {events.map((event) => (
                <li key={event.id} className="flex flex-wrap items-center justify-between gap-1 py-2">
                  <div>
                    {event.active === "active" ? (
                      <Link
                        className="font-medium text-link hover:underline"
                        href={`/admin/agents/world?agent=${event.agentId}#agent-details`}
                      >
                        {event.name}
                      </Link>
                    ) : (
                      event.name
                    )}
                    <p className="text-xs text-ink-2 capitalize">
                      {event.kind}
                      {event.error && " · Confirmed error"}
                    </p>
                  </div>
                  <time className="text-xs text-ink-2" dateTime={event.at.toISOString()}>
                    {formatDateTime(event.at, zone)}
                  </time>
                </li>
              ))}
            </ol>
          </CardBody>
        </Card>
      </div>
    </article>
  );
}

function Points({ title, items }: { title: string; items: string[] }) {
  return (
    <div>
      <h3 className="mb-2 text-lg font-semibold">{title}</h3>
      <ul className="list-disc space-y-2 pl-5 marker:text-ink-3">
        {items.map((text, i) => (
          <li key={i}>{text}</li>
        ))}
      </ul>
    </div>
  );
}
