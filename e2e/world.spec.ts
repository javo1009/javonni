import { expect, test, type Page } from "@playwright/test";
import type { WorldSnapshot } from "../src/domain/agents/world";
import { login } from "./helpers";

const world = "/admin/agents/world";
const api = "/api/admin/agents/world";

async function snapshot(page: Page, agentId?: string): Promise<WorldSnapshot> {
  // Playwright's API client can omit Secure session cookies on HTTP loopback.
  const url = agentId ? `${api}?agent=${agentId}` : api;
  return page.evaluate(async (url) => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`World returned HTTP ${response.status}`);
    return response.json();
  }, url);
}

test("the office and its live feed are private to admins", async ({ page }) => {
  await page.goto(world);
  await expect(page).toHaveURL(/\/login/);
  expect(await page.evaluate(async (url) => (await fetch(url)).status, api)).toBe(401);

  await login(page, "teacher@ascent.demo");
  await page.goto(world);
  await expect(page).toHaveURL(/\/teacher$/);
  expect(await page.evaluate(async (url) => (await fetch(url)).status, api)).toBe(403);
});

test("the office renders and polls live data on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "admin@ascent.demo");
  await page.goto("/admin/agents");
  await page.getByRole("link", { name: "Agent World" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Agent World" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Live office" }).locator("canvas")).toBeVisible();
  await expect(page.getByRole("region", { name: "Activity feed" })).toBeVisible();
  const poll = await page.waitForResponse((r) => new URL(r.url()).pathname === api);
  expect(poll.status()).toBe(200);
  const state: WorldSnapshot = await poll.json();
  await expect(page.getByRole("combobox", { name: "Inspect agent" })).toHaveValue(state.detail.agentId);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("a delegated answer can be reviewed and the lesson reaches another agent", async ({ page }) => {
  test.skip(process.env.AGENTS_FAKE_PROVIDER !== "1", "Use the demo provider on the server and in this run.");
  await login(page, "admin@ascent.demo");
  await page.goto(world);

  // Reuse one slot and one shared lesson across test runs on a persistent demo DB.
  const correction = "Check the publication date before citing a source.";
  await expect(page.locator("code").filter({ hasText: "/spawn Analyst" })).toBeVisible();
  const before = await snapshot(page);
  // The research test may already have filled the available reporting slots.
  const name = before.agents.some((a) => a.name === "Research Analyst" && a.parentId === before.detail.agentId)
    ? "Research Analyst" : "Analyst";
  const command = `/spawn ${name}`;
  const message = page.getByLabel("Your message");
  await message.fill(command);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(message).toHaveValue("");

  const after = await snapshot(page);
  const analyst = after.agents.find((a) => a.name === name && a.parentId === before.detail.agentId)!;
  expect(analyst).toBeDefined();
  expect(after.events.some((e) =>
    e.id > (before.events[0]?.id ?? 0) && e.kind === "completed" && e.agentId === analyst.id,
  )).toBe(true);

  const select = page.getByRole("combobox", { name: "Inspect agent" });
  await select.selectOption(analyst.id);
  const details = page.getByRole("region", { name: "Agent details" });
  await details.getByRole("button", { name: "Tasks" }).click();
  const task = (await snapshot(page, analyst.id)).detail.tasks[0];
  expect(task.error).toBeNull();
  expect(task.answer).toBe(`Fake reply: Report for duty as ${name}.`);
  await details.getByRole("button", { name: "Review answer" }).first().click();

  const dialog = page.getByRole("dialog", { name: "Review answer" });
  await expect(dialog).toContainText(task.answer!);
  await dialog.getByLabel("Situation").fill("Comparing sources of different ages");
  await dialog.getByLabel("Correction").fill(correction);
  await expect(dialog.getByRole("heading", { name: "Academy question" })).toBeVisible();
  await expect(dialog).toContainText(correction);
  const confirm = dialog.getByRole("button", { name: "Confirm & share" });
  await expect(confirm).toBeDisabled();
  await dialog.getByRole("checkbox").check();
  await confirm.click();
  await expect(dialog).toBeHidden();
  await expect(details).toContainText("Confirmed error");
  const reviewed = await snapshot(page, analyst.id);
  expect(reviewed.detail.tasks.find((t) => t.id === task.id)?.error).toBeTruthy();

  await page.reload();
  await select.selectOption(before.detail.agentId);
  await details.getByRole("button", { name: "Academy" }).click();
  await expect(details).toContainText(correction);
  const root = await snapshot(page);
  expect(root.detail.memories.filter((m) => m.kind === "lesson" && m.content.includes(correction))).toHaveLength(1);
});
