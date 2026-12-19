import { PHASE_PRODUCTION_BUILD } from "next/constants";

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    if (
      process.env.NEXT_PHASE === PHASE_PRODUCTION_BUILD ||
      process.env.VERCEL === "1" ||
      process.env.AGENTS_DAILY_ENABLED === "0"
    ) return;

    const { startDailySchedule } = await import("./services/agents/daily-schedule");
    startDailySchedule();
  }
}
