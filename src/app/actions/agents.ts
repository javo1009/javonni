"use server";

// Admin-only: talk to the Super Agent. Authorization lives in services/agents (chat → assertAdmin).

import { revalidatePath } from "next/cache";
import * as z from "zod";
import { runAction, type ActionResult } from "@/server/action";
import { adminContext } from "@/server/context";
import { chat, createRuntimeDeps } from "@/services/agents";
import type { ChatResult } from "@/services/agents/api-types";
import { AllProvidersFailedError } from "@/services/agents/store-types";

const MAX_MESSAGE_LENGTH = 4000;

const SendSchema = z.object({
  message: z
    .string({ error: "Write a message first." })
    .trim()
    .min(1, { error: "Write a message first." })
    .max(MAX_MESSAGE_LENGTH, {
      error: `Keep the message under ${MAX_MESSAGE_LENGTH} characters.`,
    }),
});

export async function sendToSuperAgent(input: {
  message: string;
}): Promise<ActionResult<ChatResult>> {
  const { actor, db } = await adminContext();
  const p = SendSchema.safeParse(input);
  if (!p.success) {
    return {
      ok: false,
      error: p.error.issues[0]?.message ?? "Check the message and try again.",
    };
  }
  let r: ActionResult<ChatResult>;
  try {
    r = await runAction(() =>
      chat(db, actor, p.data.message, createRuntimeDeps(db)),
    );
  } catch (e) {
    // Every provider is out of credit, down or unconfigured: tell the admin, don't crash the page.
    if (!(e instanceof AllProvidersFailedError)) throw e;
    r = { ok: false, error: e.message };
  }
  // The message and any provider cooldowns are stored even when the turn failed.
  revalidatePath("/admin/agents");
  revalidatePath("/admin/agents/world");
  return r;
}
