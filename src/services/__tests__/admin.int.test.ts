import { afterEach, beforeEach, expect, it } from "vitest";
import { auditLog } from "@/db/schema";
import { createTestDb, type TestDb } from "@/test/db";
import { makeActor } from "@/test/seed";
import {
  MIN_PASSWORD_LENGTH,
  USERS_PAGE_SIZE,
  createAccount,
  listUsers,
  resetUserPassword,
  setUserDisabled,
} from "../admin";
import { ForbiddenError, NotFoundError, ValidationError, type Actor } from "../types";
import { authenticate, getUserById } from "../users";

let t: TestDb;
let admin: Actor;
const password = "a-long-password-1";
const account = { name: "New Admin", email: "new@x.test", password };

beforeEach(async () => {
  t = await createTestDb();
  admin = await makeActor(t.db, "admin@x.test", "admin");
});
afterEach(() => t.drop());

it("blocks non-admin login, account management and modification of non-admin accounts", async () => {
  const member = await makeActor(t.db, "member@x.test", "member");
  await expect(authenticate(t.db, "member@x.test", password)).resolves.toBeNull();
  await expect(listUsers(t.db, member)).rejects.toBeInstanceOf(ForbiddenError);
  await expect(createAccount(t.db, member, account)).rejects.toBeInstanceOf(ForbiddenError);
  await expect(setUserDisabled(t.db, member, admin.id, true)).rejects.toBeInstanceOf(ForbiddenError);
  await expect(resetUserPassword(t.db, member, admin.id, password)).rejects.toBeInstanceOf(ForbiddenError);
  expect((await listUsers(t.db, admin)).rows.map((u) => u.id)).toEqual([admin.id]);
  await expect(setUserDisabled(t.db, admin, member.id, true)).rejects.toBeInstanceOf(NotFoundError);
  await expect(resetUserPassword(t.db, admin, member.id, password)).rejects.toBeInstanceOf(NotFoundError);
  expect(await t.db.select().from(auditLog)).toHaveLength(0);
});

it("creates administrator accounts, normalises email and audits without passwords", async () => {
  const user = await createAccount(t.db, admin, { ...account, name: "  New Admin ", email: " New@X.test " });
  expect(user).toMatchObject({ name: account.name, email: account.email, role: "admin" });
  expect(await authenticate(t.db, account.email, password)).toMatchObject({ id: user.id });
  const logs = await t.db.select().from(auditLog);
  expect(logs).toMatchObject([{ action: "user.create", entityId: user.id, actorId: admin.id }]);
  expect(JSON.stringify(logs)).not.toContain(password);
});

it("validates name, email, password length and duplicate addresses", async () => {
  for (const invalid of [
    { name: "A" },
    { email: "nope" },
    { password: "x".repeat(MIN_PASSWORD_LENGTH - 1) },
    { password: "x".repeat(200) },
  ]) {
    await expect(createAccount(t.db, admin, { ...account, ...invalid })).rejects.toBeInstanceOf(ValidationError);
  }
  await createAccount(t.db, admin, { ...account, password: "x".repeat(MIN_PASSWORD_LENGTH) });
  await expect(createAccount(t.db, admin, { ...account, email: "NEW@x.test" })).rejects.toThrow(/already exists/);
});

it("paginates administrator search results, treating wildcards as literals", async () => {
  for (let i = 0; i < USERS_PAGE_SIZE; i++) {
    await createAccount(t.db, admin, {
      name: `Bulk Admin ${String(i).padStart(2, "0")}`,
      email: `bulk${i}@bulk.test`,
      password: password + i,
    });
  }
  const all = await listUsers(t.db, admin);
  expect(all.total).toBe(USERS_PAGE_SIZE + 1);
  expect(all.rows).toHaveLength(USERS_PAGE_SIZE);
  const p2 = await listUsers(t.db, admin, { page: 2 });
  expect(p2.page).toBe(2);
  expect(p2.rows).toHaveLength(1);
  expect(all.rows.some((u) => u.id === p2.rows[0].id)).toBe(false);
  expect((await listUsers(t.db, admin, { page: 999 })).page).toBe(all.pageCount);
  expect((await listUsers(t.db, admin, { page: -3 })).page).toBe(1);
  expect((await listUsers(t.db, admin, { q: "bulk.test" })).total).toBe(USERS_PAGE_SIZE);
  expect((await listUsers(t.db, admin, { q: "BULK ADMIN 07" })).rows.map((u) => u.email))
    .toEqual(["bulk7@bulk.test"]);
  expect((await listUsers(t.db, admin, { q: "%" })).total).toBe(0);
});

it("disables and re-enables accounts, blocking login and session lookup while disabled", async () => {
  const user = await createAccount(t.db, admin, account);
  expect(await setUserDisabled(t.db, admin, user.id, true)).toMatchObject({ disabled: true });
  expect(await authenticate(t.db, account.email, password)).toBeNull();
  expect(await getUserById(t.db, user.id)).toBeNull();
  expect((await listUsers(t.db, admin, { status: "disabled" })).rows.map((x) => x.id)).toEqual([user.id]);
  expect((await listUsers(t.db, admin, { status: "active" })).rows.map((x) => x.id)).toEqual([admin.id]);
  await setUserDisabled(t.db, admin, user.id, false);
  expect(await authenticate(t.db, account.email, password)).not.toBeNull();
  const actions = (await t.db.select().from(auditLog)).map((l) => l.action);
  expect(actions).toContain("user.disable");
  expect(actions).toContain("user.enable");
});

it("never disables the acting administrator or the last active administrator", async () => {
  const second = await makeActor(t.db, "admin2@x.test", "admin");
  await expect(setUserDisabled(t.db, admin, admin.id, true)).rejects.toThrow(/own account/);
  // Concurrent requests by two active administrators cannot leave zero accounts.
  const results = await Promise.allSettled([
    setUserDisabled(t.db, admin, second.id, true),
    setUserDisabled(t.db, second, admin.id, true),
  ]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  const failed = results.find((r) => r.status === "rejected");
  expect(failed?.reason.message).toMatch(/last active admin/);
  expect((await listUsers(t.db, admin)).activeAdmins).toBe(1);
});

it("resets passwords and excludes secrets from the audit log", async () => {
  const user = await createAccount(t.db, admin, account);
  await resetUserPassword(t.db, admin, user.id, "brand-new-pass-34");
  expect(await authenticate(t.db, account.email, password)).toBeNull();
  expect(await authenticate(t.db, account.email, "brand-new-pass-34")).not.toBeNull();
  await expect(resetUserPassword(t.db, admin, user.id, "short")).rejects.toBeInstanceOf(ValidationError);
  expect(JSON.stringify(await t.db.select().from(auditLog))).not.toContain("brand-new-pass-34");
});

it("rejects malformed and missing account IDs", async () => {
  for (const id of ["not-a-uuid", "00000000-0000-4000-8000-000000000000"]) {
    await expect(setUserDisabled(t.db, admin, id, true)).rejects.toBeInstanceOf(NotFoundError);
    await expect(resetUserPassword(t.db, admin, id, password)).rejects.toBeInstanceOf(NotFoundError);
  }
});
