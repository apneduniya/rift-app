import { expect, type Page, test } from "@playwright/test";

/**
 * One account per person, through the real pages (dev mode: fake Google, codes on screen).
 * Also fails on any Content Security Policy violation. Fictional people only (example.com).
 */
const run = Math.random().toString(36).slice(2, 7);

function watchCsp(page: Page): string[] {
  const violations: string[] = [];
  page.on("console", (m) => {
    if (/Content Security Policy|Refused to/i.test(m.text())) violations.push(m.text());
  });
  return violations;
}

async function emailCode(page: Page, email: string | null): Promise<void> {
  await expect(page.getByRole("heading", { name: "Use your email" })).toBeVisible();
  if (email) await page.getByLabel("Email address").fill(email);
  await page.getByRole("button", { name: "Send me a code" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  const code = await page.locator(".font-mono.tracking-widest").textContent();
  await page.getByLabel("Code").fill(code ?? "");
  await page.getByRole("button", { name: "Continue" }).click();
}

async function fakeGoogle(page: Page, email: string, unverified = false): Promise<void> {
  await expect(page.getByRole("heading", { name: "Choose an account" })).toBeVisible();
  await page.getByLabel("Name").fill("Maya Tan");
  await page.getByLabel(/^Email/).fill(email);
  if (unverified) await page.getByLabel(/doesn.t vouch/).check();
  await page.getByRole("button", { name: "Next" }).click();
}

test("email first, then Google with the same address: one account with both", async ({ page }) => {
  const csp = watchCsp(page);
  const email = `maya.link.${run}@example.com`;
  await page.goto("/start");
  await page.getByLabel("Your first name").fill("Maya");
  await page.getByRole("button", { name: "Use email instead" }).click();
  await emailCode(page, email);
  await expect(page.getByRole("heading", { name: "Connect your AI" })).toBeVisible();

  await page.context().clearCookies(); // another browser, signed out
  await page.goto("/signin");
  await page.getByRole("link", { name: "Continue with Google" }).click();
  // Google reports the address with different case: still the same person.
  const [local, domain] = email.split("@");
  await fakeGoogle(page, `${local?.toUpperCase()}@${domain}`);
  await expect(page.getByRole("heading", { name: "Connect your AI" })).toBeVisible();

  await page.goto("/account");
  await expect(page.getByText(`a code sent to ${email} or Google (${email})`)).toBeVisible();
  expect(csp).toEqual([]);
});

test("Google first, then an email code for the same address: one account", async ({ page }) => {
  const csp = watchCsp(page);
  const email = `maya.gfirst.${run}@example.com`;
  await page.goto("/start");
  await page.getByLabel("Your first name").fill("Maya");
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await fakeGoogle(page, email);
  await expect(page.getByRole("heading", { name: "Connect your AI" })).toBeVisible();

  await page.context().clearCookies();
  await page.goto("/signin");
  await page.getByRole("link", { name: "Use email instead" }).click();
  await emailCode(page, email);
  await expect(page.getByRole("heading", { name: "Connect your AI" })).toBeVisible();
  await page.goto("/account");
  await expect(page.getByText(`Google (${email}) or a code sent to ${email}`)).toBeVisible();
  expect(csp).toEqual([]);
});

test("Google that doesn't vouch for the address confirms it by code first", async ({ page }) => {
  const csp = watchCsp(page);
  const email = `maya.confirm.${run}@example.com`;
  await page.goto("/start");
  await page.getByLabel("Your first name").fill("Maya");
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await fakeGoogle(page, email, true);
  await expect(page.getByText(/confirm this email with a code/)).toBeVisible();
  await expect(page.getByLabel("Email address")).toHaveValue(email);
  await emailCode(page, null);
  await expect(page.getByRole("heading", { name: "Connect your AI" })).toBeVisible();

  await page.goto("/account");
  await expect(page.getByText(`a code sent to ${email} or Google (${email})`)).toBeVisible();

  // Sign out everywhere ends this session too.
  await page.getByRole("button", { name: "Sign out everywhere" }).click();
  await page.goto("/account");
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
  expect(csp).toEqual([]);
});
