"use server";

import { redirect } from "next/navigation";
import * as z from "zod";
import { getDb } from "@/db/client";
import { createSession, deleteSession } from "@/server/session";
import { authenticate } from "@/services/users";

export type AuthFormState =
  | {
      error?: string;
      fieldErrors?: Record<string, string[]>;
      /** Non-secret values echoed back so the form keeps them after React resets it. */
      values?: { email?: string };
    }
  | undefined;

const str = (v: FormDataEntryValue | null) => (typeof v === "string" ? v.slice(0, 200) : "");

const LoginSchema = z.object({
  email: z.email({ error: "Enter a valid email address." }).trim(),
  password: z.string().min(1, { error: "Enter your password." }),
});

export async function login(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const values = { email: str(formData.get("email")) };
  const parsed = LoginSchema.safeParse({ email: formData.get("email"), password: formData.get("password") });
  if (!parsed.success) return { fieldErrors: z.flattenError(parsed.error).fieldErrors, values };
  const user = await authenticate(getDb(), parsed.data.email, parsed.data.password);
  if (user?.role !== "admin") return { error: "Email or password is incorrect.", values };
  await createSession(user.id, user.role);
  redirect("/admin");
}

export async function logout() {
  await deleteSession();
  redirect("/login");
}
