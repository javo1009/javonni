"use server";

// Admin-only: talk to the Super Agent and manually trigger trending repo adoption.
// Authorization lives in services/agents (chat / runManualAdoption -> assertAdmin).

import { revalidatePath } from "next/cache";
import * as z from "zod";
import { runAction, type ActionResult } from "@/server/action";
import { adminContext } from "@/server/context";
import { chat, createRuntimeDeps, runManualAdoption } from "@/services/agents";
import { redactSecrets, type AdoptionStatus } from "@/services/agents/adoption";
import type { ChatResult } from "@/services/agents/api-types";
import { AllProvidersFailedError } from "@/services/agents/store-types";

const MAX_MESSAGE_LENGTH = 4000;
// Slightly below /admin/agents maxDuration (60s) so slow CLI providers return a clear message.
const MANUAL_ADOPTION_TIMEOUT_MS = 55_000;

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

export type RunAdoptionSummary = {
  status: AdoptionStatus;
  repoFullName: string | null;
  summary: string | null;
};

export async function runAdoptionNow(): Promise<ActionResult<RunAdoptionSummary>> {
  const { actor, db } = await adminContext();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let r: ActionResult<RunAdoptionSummary>;
  try {
    const work = runAction(async () => {
      const res = await runManualAdoption(db, actor);
      return {
        status: res.status,
        repoFullName: res.repo?.fullName ?? null,
        summary: res.summary ?? null,
      };
    });
    void work.catch(() => undefined);
    const timeout = new Promise<ActionResult<RunAdoptionSummary>>((resolve) => {
      timer = setTimeout(() => {
        resolve({
          ok: false,
          error:
            "This adoption run is taking longer than the 60-second page limit (CLI providers can be slow). Wait a moment and refresh to check the Adoption runs card, or run `npm run agents:weekly` from the terminal.",
        });
      }, MANUAL_ADOPTION_TIMEOUT_MS);
    });
    r = await Promise.race([work, timeout]);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    r = {
      ok: false,
      error: redactSecrets(message, process.env.GITHUB_TOKEN).slice(0, 400),
    };
  } finally {
    clearTimeout(timer);
  }
  // Refresh even on failure so the newly recorded adoption_runs row appears right away.
  revalidatePath("/admin/agents");
  return r;
}
