import { closeDb, getDb } from "../src/db/client";
import type { CompactionPolicy } from "../src/domain/agents/memory";
import { compactMemories, createRuntimeDeps } from "../src/services/agents";

// Compaction job: merge old, low-importance episode memories into fewer, denser ones.
//   npm run agents:compact                 # real run (needs provider + DATABASE_URL)
//   npm run agents:compact -- --dry-run    # show what would be compacted (no LLM calls, no writes)
//   npm run agents:compact -- --threshold=20 --keep=5

function parseFlagInt(args: string[], prefix: string): number | undefined {
  const raw = args.find((a) => a.startsWith(prefix))?.slice(prefix.length);
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw)) {
    throw new Error(`Invalid numeric value for ${prefix.slice(0, -1)}: "${raw}"`);
  }
  const n = Number(raw);
  if (!Number.isSafeInteger(n)) {
    throw new Error(`Invalid numeric value for ${prefix.slice(0, -1)}: "${raw}"`);
  }
  return n;
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const threshold = parseFlagInt(args, "--threshold=");
  const keep = parseFlagInt(args, "--keep=");

  const policy: Partial<CompactionPolicy> = {};
  if (threshold !== undefined) policy.memoryThreshold = threshold;
  if (keep !== undefined) policy.keepEpisodes = keep;

  const db = getDb();
  const deps = createRuntimeDeps(db);
  const report = await compactMemories(
    db,
    { id: "cli:agents-compact", role: "admin" },
    { deps, dryRun, policy },
  );

  if (report.agents.length === 0) {
    console.log("No active agents found.");
    return;
  }

  for (const a of report.agents) {
    switch (a.status) {
      case "skipped":
        console.log(`- ${a.agentName}: skipped (${a.totalMemories} memories, ${a.reason})`);
        break;
      case "dry-run":
        console.log(
          `- ${a.agentName}: [dry-run] would compact ${a.compactedFrom} of ${a.totalMemories} memories`,
        );
        break;
      case "compacted":
        console.log(
          `- ${a.agentName}: compacted ${a.compactedFrom} -> ${a.createdCount} memories via ${a.provider}`,
        );
        break;
      case "failed":
        console.log(`- ${a.agentName}: failed (${a.reason ?? "unknown error"}); left untouched`);
        break;
    }
  }

  if (dryRun) {
    console.log(`[dry-run] Total candidates: ${report.totalCompactedFrom}. No changes made.`);
  } else {
    console.log(
      `Compaction complete: replaced ${report.totalCompactedFrom} memories with ${report.totalCreated}.`,
    );
  }
}

main()
  .then(async () => {
    await closeDb();
  })
  .catch(async (e) => {
    console.error(`agents-compact failed: ${e instanceof Error ? e.message : String(e)}`);
    await closeDb().catch(() => undefined);
    process.exit(1);
  });
