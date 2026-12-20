import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { getUserById, type PublicUser } from "@/services/users";
import type { Actor } from "@/services/types";
import { readSession } from "./session";

/**
 * Secure check: the cookie must be valid AND the user must still exist and be
 * enabled. Memoized per render pass. Returns null when signed out.
 */
export const getCurrentUser = cache(async (): Promise<PublicUser | null> => {
  const session = await readSession();
  if (!session) return null;
  const user = await getUserById(getDb(), session.sub);
  // A changed role requires fresh authentication.
  return user?.role === session.role ? user : null;
});

export async function requireRole(role: "admin"): Promise<PublicUser> {
  const user = await getCurrentUser();
  if (user?.role !== role) redirect("/login");
  return user;
}

export const toActor = (u: PublicUser): Actor => ({ id: u.id, role: u.role });
