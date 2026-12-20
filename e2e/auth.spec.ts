import { expect, test } from "@playwright/test";
import { login, logout } from "./helpers";

test("the public entry point only offers workspace sign-in", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page).toHaveTitle("Sign in · Agent World");
  await expect(page.getByRole("main")).toContainText("Sign in to your Agent World workspace.");
  await expect(page.getByRole("link")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect((await page.request.get("/register")).status()).toBe(404);
});

test("invalid credentials do not open the workspace", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Email").fill("admin@ascent.demo");
  await page.getByLabel("Password").fill("not-the-password");
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page.locator("p[role=alert]")).toContainText(/incorrect/i);
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/login$/);
});

test("the office is home until the administrator signs out", async ({ page }) => {
  await login(page, "admin@ascent.demo");
  for (const path of ["/", "/login"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/admin$/);
    await expect(page.getByRole("heading", { level: 1, name: "Agent World" })).toBeVisible();
  }
  await expect(page.locator('meta[name="description"]')).toHaveAttribute("content", /Agent World/);
  await page.getByRole("link", { name: "Administrators" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Administrators" })).toBeVisible();
  await logout(page);
  await page.goto("/admin/users");
  await expect(page).toHaveURL(/\/login$/);
});
