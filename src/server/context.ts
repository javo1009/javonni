import "server-only";
import { getDb } from "@/db/client";
import type { PublicUser } from "@/services/users";
import { getCurrentUser, requireRole, toActor } from "./dal";

function buildContext(user: PublicUser) {
  return { user, actor: toActor(user), db: getDb() };
}

export async function adminContext() {
  return buildContext(await requireRole("admin"));
}

/** Same context as adminContext(), for Route Handlers where redirects are wrong. */
export async function adminRouteContext() {
  const user = await getCurrentUser();
  if (!user) return { ok: false as const, status: 401 as const, error: "Sign in required." };
  if (user.role !== "admin") {
    return { ok: false as const, status: 403 as const, error: "You don't have access to that." };
  }
  return { ok: true as const, ...buildContext(user) };
}
