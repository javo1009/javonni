"use client";

import { useRouter } from "next/navigation";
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
import { createSseParser } from "@/domain/agents/stream";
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

type LiveStep = {
  key: string;
  agentName: string;
  text: string;
};

type StreamedReply = {
  agentName: string;
  content: string;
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
  const router = useRouter();
  const [message, setMessage] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [result, setResult] = useState<ChatResult | null>(null);
  const [streamedReply, setStreamedReply] = useState<StreamedReply | null>(null);
  const [liveSteps, setLiveSteps] = useState<LiveStep[]>([]);
  const [sent, setSent] = useState<string | null>(null);
  const [lastSent, setLastSent] = useState<string | null>(null);
  const [streaming, setStreaming] = useState(false);
  const [pending, start] = useTransition();
  const formRef = useRef<HTMLFormElement>(null);

  const busy = streaming || pending;

  async function runServerActionFallback(text: string) {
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
          setLastSent(text);
          setResult(next.result);
          setMessage("");
        }
      });
    });
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const text = message.trim();
    if (!text || busy) return;

    setError(undefined);
    setResult(null);
    setStreamedReply(null);
    setLiveSteps([]);
    setLastSent(null);
    setSent(text);
    setStreaming(true);

    let receivedEvents = 0;
    let sawTerminal = false;
    let stepIndex = 0;

    try {
      const res = await fetch("/api/admin/agents/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify({ message: text }),
      });

      if (res.status === 400 || res.status === 401 || res.status === 403) {
        const payload = (await res.json().catch(() => null)) as { error?: string } | null;
        setSent(null);
        setStreaming(false);
        setError(payload?.error ?? "Unable to send that message.");
        return;
      }

      const contentType = res.headers.get("content-type") ?? "";
      if (!res.ok || !res.body || !contentType.includes("text/event-stream")) {
        throw new Error("Streaming endpoint unavailable");
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      const parser = createSseParser<ChatResult>((ev) => {
        receivedEvents += 1;
        switch (ev.type) {
          case "agent_started": {
            const key = `start-${stepIndex++}`;
            setLiveSteps((prev) => [
              ...prev,
              { key, agentName: ev.agentName, text: "started working…" },
            ]);
            break;
          }
          case "delegated": {
            const key = `del-${stepIndex++}`;
            const verb = ev.spawned ? "spawned and delegated to" : "delegated to";
            setLiveSteps((prev) => [
              ...prev,
              { key, agentName: ev.fromAgent, text: `${verb} ${ev.toAgent}: ${ev.task}` },
            ]);
            break;
          }
          case "reply": {
            setStreamedReply({
              agentName: ev.agentName,
              content: ev.reply,
              provider: ev.provider,
            });
            break;
          }
          case "done": {
            sawTerminal = true;
            setSent(null);
            setLastSent(text);
            setStreamedReply(null);
            setResult(ev.result);
            setMessage("");
            startTransition(() => {
              router.refresh();
            });
            break;
          }
          case "error": {
            sawTerminal = true;
            setSent(null);
            setStreamedReply(null);
            setError(ev.error);
            startTransition(() => {
              router.refresh();
            });
            break;
          }
        }
      });

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        parser.push(decoder.decode(value, { stream: true }));
      }
      parser.push(decoder.decode());
      parser.flush();

      setStreaming(false);

      if (!sawTerminal) {
        if (receivedEvents === 0) {
          await runServerActionFallback(text);
        } else {
          setSent(null);
          setError("The live stream ended before finishing. Refresh to check the result.");
        }
      }
    } catch {
      setStreaming(false);
      if (receivedEvents === 0 && !sawTerminal) {
        await runServerActionFallback(text);
      } else if (!sawTerminal) {
        setSent(null);
        setError("The live connection dropped. Refresh to check the result.");
      }
    }
  }

  const latestLine = history.length > 0 ? history[history.length - 1] : null;
  const activeReply = result?.reply ?? streamedReply?.content ?? null;
  const historyHasReply =
    activeReply !== null &&
    latestLine !== null &&
    !latestLine.fromYou &&
    latestLine.content === activeReply;

  // Hide the stored copy of the active reply so it isn't shown twice.
  const shown = historyHasReply ? history.slice(0, -1) : history;

  // Show the local user bubble while in-flight, or after done until refreshed history includes it.
  const showUserBubble = sent ?? (result && lastSent && !historyHasReply ? lastSent : null);

  const latestStatus =
    liveSteps.length > 0
      ? `${liveSteps[liveSteps.length - 1].agentName} ${liveSteps[liveSteps.length - 1].text}`
      : "The Super Agent is working on it… this can take up to a minute.";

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
          {shown.length === 0 && !showUserBubble && !activeReply ? (
            <p className="py-6 text-center text-sm text-ink-2">
              No messages yet. Say hello to get started.
            </p>
          ) : (
            <ul className="space-y-3">
              {shown.map((l) => (
                <Bubble key={l.id} line={l} />
              ))}
              {showUserBubble && (
                <Bubble
                  line={{
                    id: "sending",
                    fromYou: true,
                    name: "You",
                    content: showUserBubble,
                    time: "",
                    provider: null,
                  }}
                />
              )}
              {activeReply && (
                <Bubble
                  line={{
                    id: "latest",
                    fromYou: false,
                    name: streamedReply?.agentName ?? "Super Agent",
                    content: activeReply,
                    time: "just now",
                    provider: result
                      ? ([...result.trace].reverse().find((t) => t.provider)?.provider ?? null)
                      : (streamedReply?.provider ?? null),
                  }}
                />
              )}
            </ul>
          )}
        </div>

        <div aria-live="polite" className="space-y-2">
          {busy && (
            <div className="space-y-1.5 rounded-lg border border-border bg-surface-2/40 px-3 py-2">
              <p className="text-sm text-ink-2" role="status">
                {latestStatus}
              </p>
              {liveSteps.length > 0 && (
                <ol
                  data-testid="live-stream-steps"
                  className="space-y-1 text-xs text-ink-2"
                >
                  {liveSteps.map((step) => (
                    <li key={step.key}>
                      <span className="font-semibold text-ink">{step.agentName}</span>{" "}
                      <span>{step.text}</span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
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
              disabled={busy}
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
            disabled={busy || message.trim().length === 0}
            aria-busy={busy}
          >
            {busy ? "Working…" : "Send"}
          </Button>
        </form>
      </CardBody>
    </Card>
  );
}
