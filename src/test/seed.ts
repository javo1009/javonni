import type { Actor, Db, Role } from "@/services/types";
import { createUser } from "@/services/users";

export async function makeActor(db: Db, email: string, role: Role, timezone?: string): Promise<Actor> {
  const u = await createUser(db, { email, name: email.split("@")[0], role, password: "a-long-password-1", timezone });
  return { id: u.id, role };
}
