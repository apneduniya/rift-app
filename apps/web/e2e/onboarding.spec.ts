import { expect, type Page, test } from "@playwright/test";

/**
 * The whole web sign-up in dev mode, ending with the reverse OTP sent from the WhatsApp
 * simulator and Rift's welcome. Fictional people only (example.com, +999).
 */
const shots = process.env["RIFT_SHOTS"];
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: `${shots}/onboarding-${name}.png`, fullPage: true });
};
const run = Math.random().toString(36).slice(2, 7);

test("sign up with Google, connect an AI plan and an app, say hi on WhatsApp", async ({
  page,
  context,
}) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: /assistant/i })).toBeVisible();
  await shot(page, "01-home");

  await page.getByRole("link", { name: "Get started" }).click();
  await page.getByLabel("Your first name").fill("Maya");
  await shot(page, "02-you");
  await page.getByRole("button", { name: "Continue with Google" }).click();

  await expect(page.getByRole("heading", { name: "Choose an account" })).toBeVisible();
  await shot(page, "03-fake-google");
  await page.getByLabel("Name").fill("Maya Tan");
  await page.getByLabel(/^Email/).fill(`maya.${run}@example.com`);
  await page.getByRole("button", { name: "Next", exact: true }).click();

  await expect(page.getByRole("heading", { name: "Connect your AI" })).toBeVisible();
  await shot(page, "04-ai");
  // RIFT_E2E_REAL_BOX=1: use the box agent's real sign-in check (a box already signed in to
  // Claude connects without a new sign-in); otherwise the dev shortcut.
  const claude = page.getByRole("region", { name: /Anthropic/ });
  if (process.env["RIFT_E2E_REAL_BOX"] === "1") {
    await claude.getByRole("button", { name: "Connect Claude" }).click();
  } else {
    await page.getByRole("button", { name: "Claude already connected" }).click();
  }
  await expect(claude.getByText(/Connected/)).toBeVisible({ timeout: 30_000 });
  await shot(page, "05-ai-connected");
  await page.getByRole("button", { name: "Continue" }).click();

  await expect(page.getByRole("heading", { name: "Connect your apps" })).toBeVisible();
  await shot(page, "06-apps");
  await page.getByRole("link", { name: "Connect Google Calendar" }).click();
  await expect(page.getByText("Connected")).toBeVisible();
  await shot(page, "07-apps-connected");
  await page.getByRole("button", { name: "Continue" }).click();

  await expect(page.getByRole("heading", { name: /say hi to Rift on WhatsApp/i })).toBeVisible();
  const bubble = page.getByText(/Hi Rift! My code is [0-9A-Z]{4}-[0-9A-Z]{4}/);
  await expect(bubble).toBeVisible();
  await shot(page, "08-whatsapp");

  const link = await page.getByRole("link", { name: "Open WhatsApp" }).getAttribute("href");
  expect(link).toBeTruthy();
  const sim = await context.newPage();
  await sim.goto(link ?? "");
  const composer = sim.locator("textarea");
  await expect(composer).toHaveValue(/My code is/);
  await composer.press("Enter");
  await expect(sim.locator("section").getByText(/You're connected! I'm Rift/)).toBeVisible({
    timeout: 20_000,
  });
  await shot(sim, "09-simulator-welcome");

  await expect(page.getByRole("heading", { name: /You.re all set, Maya/ })).toBeVisible({
    timeout: 20_000,
  });
  await shot(page, "10-done");
});

test("sign up with email: the code is shown on screen in development", async ({ page }) => {
  await page.goto("/start");
  await page.getByLabel("Your first name").fill("Wei");
  await page.getByRole("button", { name: "Use email instead" }).click();
  await expect(page.getByRole("heading", { name: "Use your email" })).toBeVisible();
  await page.getByLabel("Email address").fill(`wei.${run}@example.com`);
  await shot(page, "11-email");
  await page.getByRole("button", { name: "Send me a code" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  const code = await page.getByTestId("dev-code").textContent();
  expect(code).toMatch(/^\d{6}$/);
  await page.getByLabel("Code").fill(code ?? "");
  await shot(page, "12-email-code");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: "Connect your AI" })).toBeVisible();
});

test("signed-out pages: sign in and the legal placeholders", async ({ page }) => {
  await page.goto("/signin");
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
  await shot(page, "13-signin");
  await page.goto("/privacy");
  await expect(page.getByRole("heading", { name: "Privacy notice" })).toBeVisible();
  await shot(page, "14-privacy");
  await page.goto("/terms");
  await expect(page.getByRole("heading", { name: "Terms of use" })).toBeVisible();
  await shot(page, "15-terms");
});
