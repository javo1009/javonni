import { and, eq } from "drizzle-orm";
import { burnPasswordCheck, hashPassword, verifyPassword } from "@/lib/password";
import { users } from "@/db/schema";
import { isValidTimezone } from "@/lib/today";
import { ValidationError, type Db, type Role } from "./types";

export type PublicUser = { id: string; email: string; name: string; role: Role; timezone: string };

const normEmail = (e: string) => e.trim().toLowerCase();

export async function authenticate(db: Db, email: string, password: string): Promise<PublicUser | null> {
  const [row] = await db.select().from(users)
    .where(and(eq(users.email, normEmail(email)), eq(users.role, "admin")))
    .limit(1);
  if (!row || row.disabledAt) {
    await burnPasswordCheck(password); // keep timing similar for unknown emails
    return null;
  }
  if (!(await verifyPassword(password, row.passwordHash))) return null;
  return { id: row.id, email: row.email, name: row.name, role: row.role, timezone: row.timezone };
}

export async function getUserById(db: Db, id: string): Promise<PublicUser | null> {
  const [row] = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
      timezone: users.timezone,
      disabledAt: users.disabledAt,
    })
    .from(users)
    .where(eq(users.id, id))
    .limit(1);
  if (!row || row.disabledAt) return null;
  return { id: row.id, email: row.email, name: row.name, role: row.role, timezone: row.timezone };
}

export async function createUser(
  db: Db,
  input: { email: string; name: string; role: Role; password: string; timezone?: string },
): Promise<PublicUser> {
  const email = normEmail(input.email);
  const passwordHash = await hashPassword(input.password);
  try {
    const [row] = await db
      .insert(users)
      .values({
        email,
        name: input.name.trim(),
        role: input.role,
        passwordHash,
        timezone: input.timezone && isValidTimezone(input.timezone) ? input.timezone : "UTC",
      })
      .returning({ id: users.id, email: users.email, name: users.name, role: users.role, timezone: users.timezone });
    return row;
  } catch (e) {
    if (isUniqueViolation(e)) throw new ValidationError("An account with this email already exists.");
    throw e;
  }
}

function isUniqueViolation(e: unknown): boolean {
  const code = (e as { code?: string; cause?: { code?: string } })?.code ?? (e as { cause?: { code?: string } })?.cause?.code;
  return code === "23505";
}
