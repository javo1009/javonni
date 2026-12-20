import { closeDb, getDb } from "../src/db/client";
import { seedDemo } from "../src/db/seed/demo";

async function main() {
  if (!process.argv.includes("--demo")) {
    console.log("No default data required. Use --demo on an isolated database to create the demo administrator.");
    return;
  }
  console.warn("The demo account uses a public password. Never enable it on a production database.");
  const created = await seedDemo(getDb());
  console.log(created ? "Demo administrator created." : "Existing account unchanged.");
}

main().catch(() => {
  console.error("Could not create the demo account. Check the database connection and migrations.");
  process.exitCode = 1;
}).finally(closeDb);
