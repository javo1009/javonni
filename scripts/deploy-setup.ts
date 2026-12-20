// Apply migrations and optionally provision an administrator before building.
// Set SKIP_DB_SETUP=1 to skip everything (e.g. preview builds without a database).
import { eq } from "drizzle-orm";
import { closeDb, databaseUrl, directDatabaseUrl, getDb } from "../src/db/client";
import { databaseLikeEnvNames } from "../src/db/env";
import { runMigrations } from "../src/db/migrate";
import { users } from "../src/db/schema";
import { seedDemo } from "../src/db/seed/demo";
import { createUser } from "../src/services/users";

function fail(msg: string): never {
  console.error(`\n✖ Deploy setup: ${msg}\n`);
  process.exit(1);
}

async function main() {
  if (process.env.SKIP_DB_SETUP === "1") {
    console.log("Deploy setup skipped (SKIP_DB_SETUP=1).");
    return;
  }
  const pooled = databaseUrl();
  const direct = directDatabaseUrl();
  if (!pooled || !direct) {
    const seen = databaseLikeEnvNames();
    fail(
      "No Postgres connection string found (looked for DATABASE_URL, POSTGRES_URL and prefixed variants).\n" +
        "  In Vercel: Storage → create a Neon database → Connect it to this project (Production), then redeploy.\n" +
        (seen.length
          ? `  Database-looking variables present (names only): ${seen.join(", ")}`
          : "  No database-looking variables are set in this environment at all, so the database isn't connected to it yet."),
    );
  }
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32)
    fail("SESSION_SECRET must be set to a random string of at least 32 characters (Settings → Environment Variables).");

  console.log("Deploy setup: applying migrations…");
  await runMigrations(direct);

  const db = getDb(direct);
  const adminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const adminPassword = process.env.ADMIN_PASSWORD;
  if (adminEmail && adminPassword) {
    if (adminPassword.length < 12) fail("ADMIN_PASSWORD must be at least 12 characters.");
    const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, adminEmail)).limit(1);
    if (existing) console.log(`Deploy setup: admin ${adminEmail} already exists.`);
    else {
      await createUser(db, { email: adminEmail, name: process.env.ADMIN_NAME?.trim() || "Administrator", role: "admin", password: adminPassword });
      console.log(`Deploy setup: created admin ${adminEmail}. You can remove ADMIN_PASSWORD from the environment now.`);
    }
  }

  if (process.env.SEED_DEMO === "1") {
    console.warn("SEED_DEMO enables a public demo password. Use only on an isolated demo database.");
    await seedDemo(db);
  }
  await closeDb();
  console.log("Deploy setup: done.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
