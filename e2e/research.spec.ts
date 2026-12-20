import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test("only administrators can open research pages", async ({ page }) => {
  await login(page, "teacher@ascent.demo");
  for (const route of ["tasks", "reports", "resources", "performance"]) {
    await page.goto("/admin/" + route);
    await expect(page).toHaveURL(/\/teacher$/);
  }
});

test("research completes after the task page closes and retains approval history", async ({ page, context }) => {
  test.skip(process.env.AGENTS_FAKE_PROVIDER !== "1" || process.env.E2E_RESEARCH !== "1",
    "Run on an isolated demo database with the continuous worker stopped.");
  const title = "Library pilot " + Date.now();
  await login(page, "admin@ascent.demo");
  await page.goto("/admin/tasks");
  await page.getByRole("link", { name: "New task" }).click();
  await page.getByLabel("Title", { exact: true }).fill(title);
  await page.getByLabel("Instructions").fill("Assess weekend opening hours.");
  await page.getByLabel("Acceptance criteria").fill("Support the finding with a quotation.");
  await page.getByLabel("Reference text").fill("The library opens at nine on Saturdays.");
  await page.getByRole("button", { name: "Queue task" }).click();
  await expect(page).toHaveURL(/\/admin\/tasks\?q=/);
  await expect(page.getByText("Queued", { exact: true })).toBeVisible();
  const url = page.url();
  await page.close();

  const { stdout } = await promisify(execFile)("npm", ["run", "agents:worker", "--", "--once"]);
  expect(stdout).toContain("review");
  const back = await context.newPage();
  await back.goto(url);
  await expect(back.getByText("4 of 6 provider calls used")).toBeVisible();
  await back.getByRole("link", { name: "View report" }).click();
  await expect(back.getByText("Executive summary", { exact: true })).toBeVisible();
  await expect(back.getByText(/The library opens at nine/).first()).toBeVisible();
  const report = back.url();
  await back.goto(url);
  await back.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(back.getByText("Completed", { exact: true })).toBeVisible();
  await back.goto(report);
  await expect(back.getByText(/approved/i).first()).toBeVisible();
  await back.setViewportSize({ width: 390, height: 844 });
  for (const route of [report, "/admin/tasks", "/admin/resources", "/admin/performance"]) {
    await back.goto(route);
    await expect(back.getByRole("heading", { level: 1 })).toBeVisible();
    expect(await back.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), route).toBe(true);
  }
});
