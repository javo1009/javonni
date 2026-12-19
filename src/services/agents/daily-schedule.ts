import { databaseUrl, getDb } from "@/db/client";
import { addDays } from "@/domain/dates";
import { todayIn } from "@/lib/today";
import { reviewDaily } from "./daily";

// Keep one timer across development reloads. Other server processes can also
// run the job safely because reviewDaily locks and rechecks the day in Postgres.
const runtime = globalThis as typeof globalThis & { __ascentDailyTimer?: NodeJS.Timeout };

function schedule(delay: number) {
  runtime.__ascentDailyTimer = setTimeout(run, Math.max(1, delay)).unref();
}

async function run() {
  const started = new Date();
  try {
    const result = await reviewDaily(getDb(), started);
    if (result.status === "busy") {
      schedule(30_000);
      return;
    }
    // Tashkent uses UTC+05 year-round. If this review crossed midnight,
    // immediately run the next one instead of skipping the newly closed day.
    const tomorrow = addDays(todayIn("Asia/Tashkent", started), 1);
    schedule(Date.parse(tomorrow + "T00:00:00+05:00") - Date.now());
  } catch {
    // Driver errors can include SQL and parameters. Keep those out of server logs.
    console.error("Agent daily review failed. Check database connectivity and migrations. Retrying in five minutes.");
    schedule(300_000);
  }
}

export function startDailySchedule() {
  if (runtime.__ascentDailyTimer || !databaseUrl()) return;
  // Catch up on downtime without blocking Next.js startup or request handling.
  schedule(1);
}
