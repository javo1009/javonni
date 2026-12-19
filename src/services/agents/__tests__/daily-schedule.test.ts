import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { register } from "@/instrumentation";
import { databaseUrl } from "@/db/client";
import { reviewDaily } from "../daily";

vi.mock("@/db/client", () => ({ databaseUrl: vi.fn(), getDb: () => ({}) }));
vi.mock("../daily", () => ({ reviewDaily: vi.fn() }));

const job = vi.mocked(reviewDaily);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2027-01-31T18:59:59.000Z"));
  vi.stubEnv("NEXT_RUNTIME", "nodejs");
  vi.stubEnv("NEXT_PHASE", "phase-production-server");
  vi.stubEnv("VERCEL", undefined);
  vi.stubEnv("AGENTS_DAILY_ENABLED", undefined);
  vi.stubGlobal("__ascentDailyTimer", undefined);
  vi.mocked(databaseUrl).mockReturnValue("postgres:///ascent");
  job.mockResolvedValue({ status: "done", reviews: [] });
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

it("catches up once at startup and runs at each Tashkent midnight", async () => {
  await Promise.all([register(), register()]);
  expect(job).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(1);
  await vi.advanceTimersByTimeAsync(999);
  expect(job).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(job).toHaveBeenLastCalledWith({}, new Date("2027-01-31T19:00:00Z"));
  await vi.advanceTimersByTimeAsync(86_400_000);
  expect(job).toHaveBeenCalledTimes(3);
  expect(job).toHaveBeenLastCalledWith({}, new Date("2027-02-01T19:00:00Z"));
});

it("retries busy and failed reviews without exposing errors and resumes the calendar", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  job.mockResolvedValueOnce({ status: "busy" }).mockRejectedValueOnce(new Error("private query"));
  await register();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(job).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(job).toHaveBeenCalledTimes(2);
  expect(error).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(error.mock.calls)).not.toContain("private query");
  await vi.advanceTimersByTimeAsync(299_999);
  expect(job).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(job).toHaveBeenCalledTimes(3);
  await vi.advanceTimersToNextTimerAsync();
  expect(job).toHaveBeenLastCalledWith({}, new Date("2027-02-01T19:00:00Z"));
});

it("does not overlap an in-flight review that spans midnight", async () => {
  const finish = Promise.withResolvers<Awaited<ReturnType<typeof reviewDaily>>>();
  job.mockReturnValueOnce(finish.promise);
  await register();
  await vi.advanceTimersByTimeAsync(1200);
  await register();
  expect(vi.getTimerCount()).toBe(0);
  finish.resolve({ status: "done", reviews: [] });
  await vi.advanceTimersByTimeAsync(1);
  expect(job).toHaveBeenCalledTimes(2);
});

it.each([
  ["NEXT_RUNTIME", "edge"],
  ["NEXT_PHASE", "phase-production-build"],
  ["AGENTS_DAILY_ENABLED", "0"],
  ["VERCEL", "1"],
])("skips the timer when %s is %s", async (variable, value) => {
  vi.stubEnv(variable, value);
  await register();
  expect(vi.getTimerCount()).toBe(0);
});

it("skips the timer without a database", async () => {
  vi.mocked(databaseUrl).mockReturnValue(undefined);
  await register();
  expect(vi.getTimerCount()).toBe(0);
});
