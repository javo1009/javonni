import { setTimeout as wait } from "node:timers/promises";
import { closeDb, getDb } from "../src/db/client";
import { createResearchCodexProvider } from "../src/services/agents/providers/codex-cli";
import { createResearchDemo } from "../src/services/agents/research-demo";
import { createResearchWorker } from "../src/services/agents/research-worker";

async function main() {
  const once = process.argv.includes("--once");
  const demo = process.env.AGENTS_FAKE_PROVIDER === "1";
  const worker = createResearchWorker(getDb(), demo ? createResearchDemo() : createResearchCodexProvider(process.env));
  let stop = false;
  const shutdown = () => { stop = true; };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  console.log(demo ? "Research worker · offline demo" : "Research worker · Codex CLI");
  let last = "";
  do {
    try {
      const status = await worker.tick();
      if (status !== last || status === "review" || status === "failed") {
        console.log(new Date().toISOString(), status);
        last = status;
      }
      if (once && (status === "failed" || status === "offline")) process.exitCode = 1;
    } catch {
      console.error("Research worker unavailable. Check database access and migrations.");
      if (once) process.exitCode = 1;
    }
    if (once || stop) break;
    await wait(2500);
  } while (!stop);
  if (!once && last !== "busy") await worker.stop();
}

main().catch(() => {
  console.error("Research worker stopped unexpectedly. Check its configuration.");
  process.exitCode = 1;
}).finally(closeDb);
