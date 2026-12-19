import { setTimeout as sleep } from "node:timers/promises";
import { closeDb, getDb } from "../src/db/client";
import { reviewDaily } from "../src/services/agents/daily";

// Schedule at 00:00 Asia/Tashkent. Run again after downtime to catch up.
async function main() {
  const db = getDb();
  const dryRun = process.argv.includes("--dry-run");
  if (process.argv.slice(2).some((arg) => arg !== "--dry-run")) throw new Error("Usage: npm run agents:daily [-- --dry-run]");
  if (dryRun) console.log("Dry run. No reviews will be saved.");
  const deadline = Date.now() + 10 * 60_000;
  for (;;) {
    const result = await reviewDaily(db, new Date(), dryRun);
    if (result.status === "done") {
      if (!result.reviews.length) console.log("All completed days have been reviewed.");
      for (const { day, retiredId, successorId, errors, tasks } of result.reviews) {
        if (!retiredId) {
          console.log(`${day}  no eligible agent with confirmed errors`);
          continue;
        }
        const action = dryRun ? "would retire" : "retired";
        const suffix = successorId ? `, successor ${successorId}` : "";
        console.log(`${day}  ${action} ${retiredId} (${errors} errors in ${tasks} tasks)${suffix}`);
      }
      return;
    }
    if (Date.now() >= deadline) throw new Error("Agents still working. Run agents:daily again when idle.");
    await sleep(5000);
  }
}

main()
  .finally(closeDb)
  .catch((error) => {
    console.error("Daily review failed.", error instanceof Error ? error.message : "Unknown error");
    process.exitCode = 1;
  });
