"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import * as z from "zod";
import { users } from "@/db/schema";
import { runAction, type ActionResult } from "@/server/action";
import { adminContext } from "@/server/context";
import {
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  createAccount,
  resetUserPassword,
  setUserDisabled,
} from "@/services/admin";
import { NotFoundError, type Db } from "@/services/types";

const refresh = () => revalidatePath("/admin", "layout");
const bad = (e: z.ZodError): ActionResult<never> => ({
  ok: false,
  error: e.issues[0]?.message ?? "Check the form and try again.",
});

const password = z
  .string({ error: "Enter a password." })
  .min(MIN_PASSWORD_LENGTH, {
    error: `Use at least ${MIN_PASSWORD_LENGTH} characters.`,
  })
  .max(MAX_PASSWORD_LENGTH, {
    error: `Use at most ${MAX_PASSWORD_LENGTH} characters.`,
  });

const CreateSchema = z.strictObject({
  name: z
    .string()
    .trim()
    .min(2, { error: "Enter a name of at least 2 characters." })
    .max(80, { error: "Keep the name under 80 characters." }),
  email: z
    .string()
    .trim()
    .max(254, { error: "That email is too long." })
    .pipe(z.email({ error: "Enter a valid email address." })),
  password,
});

export async function createAccountAction(
  input: z.input<typeof CreateSchema>,
): Promise<ActionResult<{ email: string }>> {
  const { actor, db } = await adminContext();
  const p = CreateSchema.safeParse(input);
  if (!p.success) return bad(p.error);
  const r = await runAction(async () => {
    const u = await createAccount(db, actor, { ...p.data, role: "admin" });
    return { email: u.email };
  });
  if (r.ok) refresh();
  return r;
}

// The general account services accept all roles. Check the target independently
// of the list filter, including disabled admins so they can be re-enabled.
async function requireAdministrator(db: Db, userId: string) {
  const [account] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, userId), eq(users.role, "admin")))
    .limit(1);
  if (!account) throw new NotFoundError("Administrator account not found.");
}

export async function setUserDisabledAction(
  userId: string,
  disabled: boolean,
): Promise<ActionResult<{ name: string; disabled: boolean }>> {
  const { actor, db } = await adminContext();
  const p = z
    .object({
      userId: z.uuid({ error: "That account no longer exists." }),
      disabled: z.boolean(),
    })
    .safeParse({ userId, disabled });
  if (!p.success) return bad(p.error);
  const r = await runAction(async () => {
    await requireAdministrator(db, p.data.userId);
    return setUserDisabled(db, actor, p.data.userId, p.data.disabled);
  });
  if (r.ok) refresh();
  return r;
}

export async function resetPasswordAction(
  userId: string,
  newPassword: string,
): Promise<ActionResult<{ name: string; email: string }>> {
  const { actor, db } = await adminContext();
  const p = z
    .object({
      userId: z.uuid({ error: "That account no longer exists." }),
      password,
    })
    .safeParse({ userId, password: newPassword });
  if (!p.success) return bad(p.error);
  const r = await runAction(async () => {
    await requireAdministrator(db, p.data.userId);
    return resetUserPassword(db, actor, p.data.userId, p.data.password);
  });
  if (r.ok) refresh();
  return r;
}
