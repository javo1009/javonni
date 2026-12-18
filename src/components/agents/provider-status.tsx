import { Badge, Card, CardBody, CardHeader, StatusPill } from "@/components/ui";
import { formatDateTime } from "@/lib/format";
import type { ProviderView } from "@/services/agents/api-types";

const LABEL = {
  anthropic: "Anthropic",
  openai: "OpenAI",
};

const TRANSPORT_LABEL = {
  cli: "CLI login",
  api: "API key",
  fake: "test",
};

export function ProviderStatus({
  providers,
  timeZone,
}: {
  providers: ProviderView[];
  timeZone: string;
}) {
  return (
    <Card aria-labelledby="providers-h">
      <CardHeader
        id="providers-h"
        title="AI providers"
        subtitle="If one hits its limit, is not logged in or is down, the next one answers."
      />
      <CardBody>
        <ul className="divide-y divide-border">
          {providers.map((p) => (
            <li
              key={p.id}
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2.5 first:pt-0 last:pb-0"
            >
              <span className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-ink">{LABEL[p.id]}</span>
                {p.configured && p.transport && <Badge>{TRANSPORT_LABEL[p.transport]}</Badge>}
              </span>
              <span className="text-right">
                {!p.configured ? (
                  <StatusPill tone="neutral" label="Not installed or no key" />
                ) : p.needsLogin ? (
                  <StatusPill tone="risk" label="Needs login" />
                ) : p.exhaustedUntil ? (
                  <StatusPill
                    tone="warn"
                    label={`Limit reached until ${formatDateTime(new Date(p.exhaustedUntil), timeZone)}`}
                  />
                ) : (
                  <StatusPill tone="good" label="Available" />
                )}
                {p.configured && p.needsLogin && p.loginHint && (
                  <span className="mt-0.5 block max-w-64 break-words text-xs text-ink-2">
                    {p.loginHint}
                  </span>
                )}
                {p.configured && !p.needsLogin && p.exhaustedUntil && p.reason && (
                  <span className="mt-0.5 block max-w-64 break-words text-xs text-ink-2">
                    {p.reason}
                  </span>
                )}
              </span>
            </li>
          ))}
        </ul>
      </CardBody>
    </Card>
  );
}
