import { closeDb, getDb } from "../src/db/client";
import { adoptTrendingRepo, redactSecrets } from "../src/services/agents/adoption";
import { createRuntimeDeps } from "../src/services/agents";

// Weekly job: adopt the most-starred new GitHub repo we have not studied yet.
//   npm run agents:weekly              # real run (needs LLM keys + DATABASE_URL)
//   npm run agents:weekly -- --dry-run # only shows which repo would be adopted

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const token = process.env.GITHUB_TOKEN?.trim() || undefined;

  const db = getDb();
  const deps = createRuntimeDeps(db);
  const result = await adoptTrendingRepo(deps, { dryRun, githubToken: token });

  switch (result.status) {
    case "none-found":
      console.log("No trending repositories found this week.");
      break;
    case "already-adopted":
      console.log("All of this week's top repositories are already adopted. Nothing to do.");
      break;
    case "dry-run":
      console.log(`[dry-run] Would adopt ${result.repo?.fullName} (${result.repo?.stars} stars): ${result.repo?.url}`);
      break;
    case "adopted":
      console.log(`Adopted ${result.repo?.fullName} (${result.repo?.stars} stars): ${result.repo?.url}`);
      console.log(`Summary: ${result.summary}`);
      break;
  }
}

main()
  .then(async () => {
    await closeDb();
  })
  .catch(async (e) => {
    const message = e instanceof Error ? e.message : String(e);
    console.error(`weekly-trending failed: ${redactSecrets(message, process.env.GITHUB_TOKEN)}`);
    await closeDb().catch(() => undefined);
    process.exit(1);
  });
