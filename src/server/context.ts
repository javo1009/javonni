import "server-only";
import { cache } from "react";
import { getDb } from "@/db/client";
import { todayIn } from "@/lib/today";
import { getActiveCurriculum } from "@/services/curriculum";
import { NotFoundError } from "@/services/types";
import { getCurrentUser, requireRole, toActor } from "./dal";
import type { PublicUser } from "@/services/users";

/** The active curriculum, fetched once per request. Throws NotFoundError if none is active. */
export const getCurriculum = cache(() => getActiveCurriculum(getDb()));

/** Like getCurriculum, but null on a fresh database with no active version. */
export const getCurriculumOrNull = cache(async () => {
  try {
    return await getCurriculum();
  } catch (e) {
    if (e instanceof NotFoundError) return null;
    throw e;
  }
});

function buildContext(user: PublicUser) {
  return { user, actor: toActor(user), db: getDb(), today: todayIn(user.timezone), now: Date.now() };
}

async function contextFor(roles: Parameters<typeof requireRole>) {
  const user = await requireRole(...roles);
  return buildContext(user);
}

export const studentContext = () => contextFor(["student"]);
export const teacherContext = () => contextFor(["teacher", "admin"]);
export const adminContext = () => contextFor(["admin"]);

/** Same context as adminContext(), for Route Handlers where redirects are wrong. */
export async function adminRouteContext() {
  const user = await getCurrentUser();
  if (!user) return { ok: false as const, status: 401 as const, error: "Sign in required." };
  if (user.role !== "admin") {
    return { ok: false as const, status: 403 as const, error: "You don't have access to that." };
  }
  return { ok: true as const, ...buildContext(user) };
}
