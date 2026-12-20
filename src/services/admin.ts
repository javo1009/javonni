import { and, asc, desc, eq, ilike, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import { auditLog, users } from "@/db/schema";
import { hashPassword } from "@/lib/password";
import { ForbiddenError, NotFoundError, ValidationError, type Actor, type Db } from "./types";
import { createUser } from "./users";

export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 128;
export const USERS_PAGE_SIZE = 20;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Serialise account changes so two admins can't each disable "the other" admin. */
const USERS_LOCK = sql`select pg_advisory_xact_lock(hashtext('ascent.admin.users'))`;

export function assertAdmin(actor: Actor): void {
  if (actor.role !== "admin")
    throw new ForbiddenError("Only admins can do that.");
}

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

async function audit(
  db: Db | Tx,
  actor: Actor,
  action: string,
  entity: string,
  entityId: string | null,
  meta: Record<string, unknown> = {},
) {
  await db
    .insert(auditLog)
    .values({ actorId: actor.id, action, entity, entityId, meta });
}

export type AccountStatus = "active" | "disabled";

export type UserRow = {
  id: string;
  name: string;
  email: string;
  createdAt: Date;
  disabledAt: Date | null;
};

export type UserList = {
  rows: UserRow[];
  total: number;
  page: number;
  pageCount: number;
  pageSize: number;
  activeAdmins: number;
};

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export async function listUsers(
  db: Db,
  actor: Actor,
  filter: {
    q?: string;
    status?: AccountStatus;
    page?: number;
  } = {},
): Promise<UserList> {
  assertAdmin(actor);
  const conds: SQL[] = [eq(users.role, "admin")];
  const q = (filter.q ?? "").trim().slice(0, 100);
  if (q) {
    const like = `%${escapeLike(q)}%`;
    conds.push(or(ilike(users.name, like), ilike(users.email, like))!);
  }
  if (filter.status === "active") conds.push(isNull(users.disabledAt));
  if (filter.status === "disabled") conds.push(isNotNull(users.disabledAt));
  const where = and(...conds);

  const [{ n: total }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(users)
    .where(where);
  const [{ n: activeAdmins }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(users)
    .where(and(eq(users.role, "admin"), isNull(users.disabledAt)));
  const pageCount = Math.max(1, Math.ceil(total / USERS_PAGE_SIZE));
  const page = Math.min(
    Math.max(1, Math.floor(filter.page ?? 1) || 1),
    pageCount,
  );

  const rows = await db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      createdAt: users.createdAt,
      disabledAt: users.disabledAt,
    })
    .from(users)
    .where(where)
    .orderBy(desc(users.createdAt), asc(users.name), asc(users.id))
    .limit(USERS_PAGE_SIZE)
    .offset((page - 1) * USERS_PAGE_SIZE);
  return {
    rows,
    total,
    page,
    pageCount,
    pageSize: USERS_PAGE_SIZE,
    activeAdmins,
  };
}

function checkPassword(password: string) {
  if (password.length < MIN_PASSWORD_LENGTH)
    throw new ValidationError(
      `Use a password of at least ${MIN_PASSWORD_LENGTH} characters.`,
    );
  if (password.length > MAX_PASSWORD_LENGTH)
    throw new ValidationError(`Use at most ${MAX_PASSWORD_LENGTH} characters.`);
}

export async function createAccount(
  db: Db,
  actor: Actor,
  input: { name: string; email: string; password: string },
) {
  assertAdmin(actor);
  const name = input.name.trim();
  const email = input.email.trim().toLowerCase();
  if (name.length < 2 || name.length > 80)
    throw new ValidationError("Enter a name of 2 to 80 characters.");
  if (!EMAIL_RE.test(email) || email.length > 254)
    throw new ValidationError("Enter a valid email address.");
  checkPassword(input.password);
  const user = await createUser(db, {
    name,
    email,
    role: "admin",
    password: input.password,
  });
  await audit(db, actor, "user.create", "user", user.id, {
    role: user.role,
    email: user.email,
  });
  return user;
}

/**
 * Enable or disable an account. Refuses to disable yourself or the last active admin
 * (otherwise nobody could sign in to fix it). A disabled account is rejected on its next request.
 */
export async function setUserDisabled(
  db: Db,
  actor: Actor,
  userId: string,
  disabled: boolean,
): Promise<{ name: string; disabled: boolean }> {
  assertAdmin(actor);
  if (!UUID_RE.test(userId))
    throw new NotFoundError("That account no longer exists.");
  return db.transaction(async (tx) => {
    await tx.execute(USERS_LOCK);
    const [u] = await tx
      .select({
        id: users.id,
        name: users.name,
        role: users.role,
        disabledAt: users.disabledAt,
      })
      .from(users)
      .where(and(eq(users.id, userId), eq(users.role, "admin")))
      .limit(1);
    if (!u) throw new NotFoundError("That account no longer exists.");
    if (disabled) {
      if (u.id === actor.id)
        throw new ValidationError("You can't disable your own account.");
      if (!u.disabledAt) {
        const [{ n }] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(users)
          .where(and(eq(users.role, "admin"), isNull(users.disabledAt)));
        if (n <= 1)
          throw new ValidationError(
            "This is the last active admin. Create or enable another admin first.",
          );
      }
    }
    if (!!u.disabledAt !== disabled) {
      await tx
        .update(users)
        .set({ disabledAt: disabled ? new Date() : null })
        .where(and(eq(users.id, u.id), eq(users.role, "admin")));
      await audit(
        tx,
        actor,
        disabled ? "user.disable" : "user.enable",
        "user",
        u.id,
        { role: u.role },
      );
    }
    return { name: u.name, disabled };
  });
}

/** Set a new temporary password. The person should change it after signing in. */
export async function resetUserPassword(
  db: Db,
  actor: Actor,
  userId: string,
  newPassword: string,
): Promise<{ name: string; email: string }> {
  assertAdmin(actor);
  if (!UUID_RE.test(userId))
    throw new NotFoundError("That account no longer exists.");
  checkPassword(newPassword);
  const passwordHash = await hashPassword(newPassword);
  const [u] = await db
    .update(users)
    .set({ passwordHash })
    .where(and(eq(users.id, userId), eq(users.role, "admin")))
    .returning({ id: users.id, name: users.name, email: users.email });
  if (!u) throw new NotFoundError("That account no longer exists.");
  await audit(db, actor, "user.password_reset", "user", u.id);
  return { name: u.name, email: u.email };
}
