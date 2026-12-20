import { expect, it } from "vitest";
import { agents, users } from "@/db/schema";
import { seedDemo } from "@/db/seed/demo";
import { authenticate } from "@/services/users";
import { createTestDb } from "@/test/db";

it("provisions only one demo administrator and leaves its credentials intact on repeat runs", async () => {
  const { db, drop } = await createTestDb();
  try {
    expect(await seedDemo(db)).toBe(true);
    const [first] = await db.select().from(users);
    expect(first).toMatchObject({ role: "admin", email: "admin@ascent.demo" });
    expect(await seedDemo(db)).toBe(false);
    expect(await db.select().from(users)).toEqual([first]);
    expect(await authenticate(db, first.email, "ascent-demo-2027")).toMatchObject({ id: first.id });
    expect(await db.select().from(agents)).toHaveLength(0);
  } finally {
    await drop();
  }
});
