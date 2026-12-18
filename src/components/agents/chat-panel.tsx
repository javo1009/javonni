"use client";

import { startTransition, useRef, useState, useTransition } from "react";
import { sendToSuperAgent } from "@/app/actions/agents";
import {
  Badge,
  Banner,
  Button,
  Card,
  CardBody,
  CardHeader,
  FormError,
  Textarea,
} from "@/components/ui";
import type { ChatResult } from "@/services/agents/api-types";

/** One line of the stored conversation between you and the Super Agent (plain JSON from the server). */
export type ChatLine = {
  id: string;
  fromYou: boolean;
  name: string;
  content: string;
  time: string;
  provider: string | null;
};

const MAX_LENGTH = 4000;

function Bubble({ line }: { line: ChatLine }) {
  return (
    <li className={line.fromYou ? "flex justify-end" : "flex justify-start"}>
      <div
        className={`max-w-[92%] rounded-xl border px-3.5 py-2.5 text-sm ${
          line.fromYou
            ? "border-transparent bg-brand-soft text-ink"
            : "border-border bg-surface-2 text-ink"
        }`}
      >
        <p className="mb-1 flex flex-wrap items-center gap-x-2 text-xs text-ink-2">
          <span className="font-semibold text-ink">
            {line.fromYou ? "You" : line.name}
          </span>
          {line.time && <span>{line.time}</span>}
          {line.provider && <Badge>{line.provider}</Badge>}
        </p>
        <p className="whitespace-pre-wrap break-words">{line.content}</p>
      </div>
    </li>
  );
}

function Trace({ result }: { result: ChatResult }) {
  if (result.trace.length === 0) return null;
  return (
    <details className="mt-2 rounded-lg border border-border bg-surface px-3 py-2 text-sm">
      <summary className="cursor-pointer font-medium text-ink">
        How it was handled ({result.trace.length}{" "}
        {result.trace.length === 1 ? "step" : "steps"})
      </summary>
      <ol className="mt-2 space-y-1.5">
        {result.trace.map((t, i) => (
          <li key={i} className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-semibold text-ink">{t.agentName}</span>
            <span className="text-ink-2">{t.note}</span>
            {t.provider && <Badge>{t.provider}</Badge>}
          </li>
        ))}
      </ol>
    </details>
  );
}

export function ChatPanel({ history }: { history: ChatLine[] }) {
  const [message, setMessage] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [result, setResult] = useState<ChatResult | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const formRef = useRef<HTMLFormElement>(null);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const text = message.trim();
    if (!text || pending) return;
    setError(undefined);
    setResult(null);
    setSent(text);
    start(async () => {
      let next: { result?: ChatResult; error?: string };
      try {
        const r = await sendToSuperAgent({ message: text });
        next = r.ok ? { result: r.data } : { error: r.error };
      } catch {
        next = {
          error: "Something went wrong while sending. Try again in a moment.",
        };
      }
      // State set after an await must be re-wrapped so it lands together with the refreshed history.
      startTransition(() => {
        setSent(null);
        setError(next.error);
        if (next.result) {
          setResult(next.result);
          setMessage("");
        }
      });
    });
  }

  // The reply is rendered from `result` right away; hide its stored copy so it isn't shown twice.
  const shown =
    result && history.length > 0 && !history[history.length - 1].fromYou
      ? history[history.length - 1].content === result.reply
        ? history.slice(0, -1)
        : history
      : history;

  return (
    <Card aria-labelledby="chat-h">
      <CardHeader
        id="chat-h"
        title="Talk to the Super Agent"
        subtitle="It plans the work, hands parts to its specialist sub-agents and reports back."
      />
      <CardBody className="space-y-4">
        <div
          role="log"
          aria-label="Conversation"
          tabIndex={0}
          className="max-h-[28rem] overflow-y-auto rounded-lg border border-border bg-surface-2/40 p-3"
        >
          {shown.length === 0 && !sent && !result ? (
            <p className="py-6 text-center text-sm text-ink-2">
              No messages yet. Say hello to get started.
            </p>
          ) : (
            <ul className="space-y-3">
              {shown.map((l) => (
                <Bubble key={l.id} line={l} />
              ))}
              {sent && (
                <Bubble
                  line={{
                    id: "sending",
                    fromYou: true,
                    name: "You",
                    content: sent,
                    time: "",
                    provider: null,
                  }}
                />
              )}
              {result && (
                <Bubble
                  line={{
                    id: "latest",
                    fromYou: false,
                    name: "Super Agent",
                    content: result.reply,
                    time: "just now",
                    provider:
                      [...result.trace].reverse().find((t) => t.provider)
                        ?.provider ?? null,
                  }}
                />
              )}
            </ul>
          )}
        </div>

        <div aria-live="polite" className="space-y-2">
          {pending && (
            <p className="text-sm text-ink-2" role="status">
              The Super Agent is working on it… this can take up to a minute.
            </p>
          )}
          {result?.levelUps.map((l) => (
            <Banner
              key={`${l.agentName}-${l.level}`}
              tone="good"
              title={`Level up! ${l.agentName} reached level ${l.level}`}
            />
          ))}
          {result?.failovers.map((f, i) => (
            <Banner
              key={i}
              tone="warn"
              title={`Switched provider: ${f.from} → ${f.to}`}
            >
              The first provider couldn&apos;t answer, so the request moved on
              automatically.
            </Banner>
          ))}
          {result?.partial && (
            <Banner tone="warn" title="Stopped early">
              A safety limit (calls, depth or time) ended this turn before every
              step finished. What you see is what was done so far.
            </Banner>
          )}
          {result && <Trace result={result} />}
        </div>

        <form
          ref={formRef}
          onSubmit={submit}
          className="space-y-3"
          aria-label="Message the Super Agent"
        >
          <div className="space-y-1.5">
            <label
              htmlFor="agent-message"
              className="block text-sm font-medium text-ink"
            >
              Your message
            </label>
            <Textarea
              id="agent-message"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  formRef.current?.requestSubmit();
                }
              }}
              maxLength={MAX_LENGTH}
              required
              disabled={pending}
              placeholder="Ask for a plan, a summary, or something to research…"
              aria-describedby="agent-message-hint"
            />
            <p id="agent-message-hint" className="text-xs text-ink-3">
              Don&apos;t include student or teacher personal details. Press Ctrl
              or ⌘ + Enter to send. {message.length}/{MAX_LENGTH}
            </p>
          </div>
          <FormError message={error} />
          <Button
            type="submit"
            disabled={pending || message.trim().length === 0}
            aria-busy={pending}
          >
            {pending ? "Working…" : "Send"}
          </Button>
        </form>
      </CardBody>
    </Card>
  );
}
