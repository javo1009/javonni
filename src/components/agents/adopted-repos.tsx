import { Card, CardBody, CardHeader, EmptyState } from "@/components/ui";
import { formatDateTime } from "@/lib/format";
import type { AdoptedRepoView } from "@/services/agents/api-types";

export function AdoptedRepos({
  repos,
  timeZone,
}: {
  repos: AdoptedRepoView[];
  timeZone: string;
}) {
  return (
    <Card aria-labelledby="adopted-h">
      <CardHeader
        id="adopted-h"
        title="Adopted repositories"
        subtitle="Trending open-source projects the agents studied for ideas."
      />
      <CardBody>
        {repos.length === 0 ? (
          <EmptyState title="Nothing adopted yet">
            Nothing adopted yet — the weekly job runs on Sundays.
          </EmptyState>
        ) : (
          <ul className="space-y-3">
            {repos.map((r) => (
              <li
                key={r.fullName}
                className="rounded-lg border border-border bg-surface-2/40 p-3"
              >
                <p className="flex flex-wrap items-baseline justify-between gap-x-3">
                  <a
                    href={r.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="break-all font-semibold text-link underline-offset-2 hover:underline"
                  >
                    {r.fullName}
                    <span className="sr-only"> (opens in a new tab)</span>
                  </a>
                  <span className="tabular text-xs text-ink-2">
                    ★ {r.stars.toLocaleString("en-GB")} ·{" "}
                    <time dateTime={r.adoptedAt}>
                      {formatDateTime(new Date(r.adoptedAt), timeZone)}
                    </time>
                  </span>
                </p>
                {r.summary && (
                  <p className="mt-1.5 line-clamp-4 whitespace-pre-wrap break-words text-sm text-ink-2">
                    {r.summary}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardBody>
    </Card>
  );
}
