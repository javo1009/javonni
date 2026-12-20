import { users } from "@/db/schema";
import type { Db } from "@/db/client";
import { hashPassword } from "@/lib/password";

/** Development only. Never replace an existing administrator's credentials. */
export async function seedDemo(db: Db) {
  const inserted = await db.insert(users).values({
    email: "admin@ascent.demo",
    name: "Avery Admin",
    role: "admin",
    passwordHash: await hashPassword("ascent-demo-2027"),
  }).onConflictDoNothing({ target: users.email }).returning({ id: users.id });
  return inserted.length > 0;
}
