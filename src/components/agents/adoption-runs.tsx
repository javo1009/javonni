"use client";

import { useRouter } from "next/navigation";
import { startTransition, useState, useTransition } from "react";
import { runAdoptionNow } from "@/app/actions/agents";
import {
  Badge,
  Banner,
  Button,
  Card,
  CardBody,
  CardHeader,
  EmptyState,
  FormError,
} from "@/components/ui";
import { formatDateTime } from "@/lib/format";
import type { AdoptionRunView } from "@/services/agents/api-types";

const CLIENT_TIMEOUT_MS = 58_000;

const STATUS_META: Record<
  AdoptionRunView["status"],
  { label: string; tone: "good" | "brand" | "warn" | "risk" | "neutral" }
> = {
  adopted: { label: "Adopted", tone: "good" },
  "dry-run": { label: "Dry run", tone: "brand" },
  running: { label: "Running", tone: "brand" },
  "none-found": { label: "None found", tone: "neutral" },
  "already-adopted": { label: "Already adopted", tone: "neutral" },
  failed: { label: "Failed", tone: "risk" },
};

function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

export function AdoptionRuns({
  runs,
  timeZone,
}: {
  runs: AdoptionRunView[];
  timeZone: string;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | undefined>();
  const [notice, setNotice] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);
  const [refreshing, start] = useTransition();

  const busy = isPending || refreshing;

  async function handleRun() {
    if (busy) return;
    setError(undefined);
    setNotice(null);
    setIsPending(true);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<{ kind: "timeout" }>((resolve) => {
        timer = setTimeout(() => resolve({ kind: "timeout" }), CLIENT_TIMEOUT_MS);
      });
      const call = runAdoptionNow().then((res) => ({ kind: "result" as const, res }));
      const outcome = await Promise.race([call, timeout]);

      if (outcome.kind === "timeout") {
        setError(
          "The request timed out after nearly 60 seconds. CLI providers can take longer — refresh shortly or run `npm run agents:weekly` directly.",
        );
      } else if (!outcome.res.ok) {
        setError(outcome.res.error);
      } else {
        const { status, repoFullName } = outcome.res.data;
        if (status === "adopted" && repoFullName) {
          setNotice(`Adopted ${repoFullName}.`);
        } else if (status === "already-adopted") {
          setNotice("All eligible trending repositories were already adopted.");
        } else if (status === "none-found") {
          setNotice("No eligible trending repositories matched the selection policy.");
        } else {
          setNotice(`Adoption run finished (${status}).`);
        }
      }
      start(() => {
        startTransition(() => {
          router.refresh();
        });
      });
    } catch {
      setError(
        "The request failed or timed out before finishing. Refresh to check the run history, or run `npm run agents:weekly` from the terminal.",
      );
      start(() => {
        startTransition(() => {
          router.refresh();
        });
      });
    } finally {
      clearTimeout(timer);
      setIsPending(false);
    }
  }

  return (
    <Card aria-labelledby="adoption-runs-h">
      <CardHeader
        id="adoption-runs-h"
        title="Adoption runs"
        subtitle="Last 10 weekly and manual runs."
        action={
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={handleRun}
            disabled={busy}
            aria-busy={busy}
          >
            {busy ? "Running…" : "Run adoption now"}
          </Button>
        }
      />
      <CardBody className="space-y-3">
        <div aria-live="polite" className="space-y-2">
          {busy && (
            <p className="text-sm text-ink-2" role="status">
              Checking GitHub trending repositories and running Research Scout… CLI providers can take up to a minute.
            </p>
          )}
          {notice && <Banner tone="good" title={notice} />}
          <FormError message={error} />
        </div>

        {runs.length === 0 ? (
          <EmptyState title="No runs yet">
            Click &ldquo;Run adoption now&rdquo; or run{" "}
            <code className="text-xs">npm run agents:weekly</code> to start the first run.
          </EmptyState>
        ) : (
          <ul className="space-y-2.5">
            {runs.map((r) => {
              const meta = STATUS_META[r.status];
              return (
                <li
                  key={r.id}
                  className="rounded-lg border border-border bg-surface-2/40 p-3 text-sm"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge tone={meta.tone}>{meta.label}</Badge>
                      <Badge>{r.trigger}</Badge>
                      {r.provider && <Badge>{r.provider}</Badge>}
                    </div>
                    <span className="tabular text-xs text-ink-2">
                      {r.status === "running" ? "in progress" : formatDuration(r.durationMs)} ·{" "}
                      <time dateTime={r.startedAt}>
                        {formatDateTime(new Date(r.startedAt), timeZone)}
                      </time>
                    </span>
                  </div>
                  <p className="mt-1.5 break-all font-medium text-ink">
                    {r.repoFullName ? (
                      <a
                        href={`https://github.com/${r.repoFullName}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-link underline-offset-2 hover:underline"
                      >
                        {r.repoFullName}
                        <span className="sr-only"> (opens in a new tab)</span>
                      </a>
                    ) : (
                      <span className="text-ink-2">No repository</span>
                    )}
                  </p>
                  {r.errorMessage && (
                    <p
                      className={`mt-1 whitespace-pre-wrap break-words text-xs ${
                        r.status === "failed" ? "text-risk" : "text-ink-2"
                      }`}
                    >
                      {r.errorMessage}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </CardBody>
    </Card>
  );
}
