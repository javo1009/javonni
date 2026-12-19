import * as z from "zod";
import { formatSseEvent, type ChatStreamEvent } from "@/domain/agents/stream";
import { adminRouteContext } from "@/server/context";
import { chat, createRuntimeDeps, MAX_MESSAGE_CHARS } from "@/services/agents";
import type { ChatResult } from "@/services/agents/api-types";
import { AllProvidersFailedError } from "@/services/agents/store-types";
import { ForbiddenError, NotFoundError, ValidationError } from "@/services/types";

// Matches /admin/agents page duration so multi-step delegations can finish.
export const maxDuration = 60;

const NO_STORE_JSON = { "Cache-Control": "private, no-store" };

const SendSchema = z.object({
  message: z
    .string({ error: "Write a message first." })
    .trim()
    .min(1, { error: "Write a message first." })
    .max(MAX_MESSAGE_CHARS, {
      error: `Keep the message under ${MAX_MESSAGE_CHARS} characters.`,
    }),
});

/**
 * Admin-only Server-Sent Events endpoint for live Super Agent chat progress.
 * /api is excluded from src/proxy.ts, so authorization is checked explicitly via
 * adminRouteContext() (and re-checked inside chat() -> assertAdmin).
 */
export async function POST(req: Request): Promise<Response> {
  const ctx = await adminRouteContext();
  if (!ctx.ok) {
    return Response.json({ error: ctx.error }, { status: ctx.status, headers: NO_STORE_JSON });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Send valid JSON." }, { status: 400, headers: NO_STORE_JSON });
  }

  const parsed = SendSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      { error: parsed.error.issues[0]?.message ?? "Check the message and try again." },
      { status: 400, headers: NO_STORE_JSON },
    );
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = req.signal.aborted;
      const onAbort = () => {
        closed = true;
        try {
          controller.close();
        } catch {
          // Already closed.
        }
      };
      req.signal.addEventListener("abort", onAbort, { once: true });

      const send = (event: ChatStreamEvent<ChatResult>) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(formatSseEvent(event)));
        } catch {
          closed = true;
        }
      };

      try {
        const result = await chat(ctx.db, ctx.actor, parsed.data.message, createRuntimeDeps(ctx.db), {
          onEvent: (ev) => send(ev),
        });
        send({ type: "done", result });
      } catch (e) {
        if (
          e instanceof AllProvidersFailedError ||
          e instanceof ValidationError ||
          e instanceof ForbiddenError ||
          e instanceof NotFoundError
        ) {
          send({ type: "error", error: e.message });
        } else {
          console.error("[agents-chat-stream] failed:", e instanceof Error ? e.message : "unknown error");
          send({
            type: "error",
            error: "Something went wrong while talking to the Super Agent.",
          });
        }
      } finally {
        req.signal.removeEventListener("abort", onAbort);
        if (!closed) {
          closed = true;
          try {
            controller.close();
          } catch {
            // Already closed.
          }
        }
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "private, no-store, no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
