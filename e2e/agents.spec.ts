import { expect, test } from "@playwright/test";
import { login } from "./helpers";

// Needs the app server started with AGENTS_FAKE_PROVIDER=1 (deterministic fake AI providers, no keys, no network):
//   AGENTS_FAKE_PROVIDER=1 npm run dev     and then     AGENTS_FAKE_PROVIDER=1 npm run test:e2e
// The variable is also read here so the suite skips itself instead of calling real providers.
test.skip(
  process.env.AGENTS_FAKE_PROVIDER !== "1",
  "Set AGENTS_FAKE_PROVIDER=1 for both the app server and this run.",
);

test.describe.configure({ mode: "serial" });

test("an admin talks to the Super Agent and sees the agent tree", async ({ page }) => {
  await login(page, "admin@ascent.demo");
  await page.getByRole("link", { name: "Agents" }).click();
  await expect(page).toHaveURL(/\/admin\/agents/);
  await expect(page.getByRole("heading", { level: 1, name: "Agents" })).toBeVisible();

  const tree = page.getByRole("region", { name: "Agent tree" });
  await expect(tree.getByRole("link", { name: "Super Agent" })).toBeVisible();
  await expect(tree.getByText(/^Lv \d+$/).first()).toBeVisible();
  await expect(page.getByRole("region", { name: "AI providers" })).toBeVisible();
  await expect(page.getByText(/nothing adopted yet|★/i).first()).toBeVisible();

  const text = `hello ${Date.now()}`;
  await page.getByLabel("Your message").fill(text);
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByText(`Fake reply: ${text}`).first()).toBeVisible();

  // The conversation is stored: it is still there after a reload.
  await page.reload();
  await expect(page.getByRole("log", { name: "Conversation" })).toContainText(text);
  await expect(page.getByRole("log", { name: "Conversation" })).toContainText(`Fake reply: ${text}`);

  // Choosing an agent shows its memory.
  await page.getByRole("region", { name: "Agent tree" }).getByRole("link", { name: "Super Agent" }).click();
  await expect(page).toHaveURL(/agent=/);
  await expect(page.getByRole("region", { name: /^Memory: Super Agent/ })).toBeVisible();
});

test("an empty message can't be sent", async ({ page }) => {
  await login(page, "admin@ascent.demo");
  await page.goto("/admin/agents");
  await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();
});

test("non-admins are turned away from /admin/agents", async ({ page }) => {
  await page.goto("/admin/agents");
  await expect(page).toHaveURL(/\/login/);

  await login(page, "teacher@ascent.demo");
  await page.goto("/admin/agents");
  await expect(page).toHaveURL(/\/teacher$/);
});
