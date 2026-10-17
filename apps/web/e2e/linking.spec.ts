import { expect, test } from "@playwright/test";
import { fakeSignIn, watchCsp } from "./helpers";

/**
 * One account per person, through the real pages (dev mode: fake Google and Microsoft). Also
 * fails on any Content Security Policy violation. Fictional people only (example.com).
 */
const run = Math.random().toString(36).slice(2, 7);

test("Google first, then Microsoft with the same verified address: one account", async ({
  page,
}) => {
  const csp = watchCsp(page);
  const email = `maya.link.${run}@example.com`;
  await page.goto("/start");
  await page.getByRole("link", { name: "Continue with Google" }).click();
  await fakeSignIn(page, { name: "Maya Tan", email });
  await expect(page.getByRole("heading", { name: "Send Otie one message" })).toBeVisible();

  await page.context().clearCookies(); // another browser, signed out
  await page.goto("/signin");
  await page.getByRole("link", { name: "Continue with Microsoft" }).click();
  // Reported with different case: still the same person.
  const [local, domain] = email.split("@");
  await fakeSignIn(page, { name: "Maya Tan", email: `${local?.toUpperCase()}@${domain}` });
  await expect(page.getByRole("heading", { name: "Send Otie one message" })).toBeVisible();

  await page.goto("/account");
  await expect(page.getByText(`Google (${email}) or Microsoft (${email})`)).toBeVisible();
  expect(csp).toEqual([]);
});

test("an address the provider doesn't vouch for never joins an existing account", async ({
  page,
}) => {
  const email = `maya.unverified.${run}@example.com`;
  await page.goto("/start");
  await page.getByRole("link", { name: "Continue with Google" }).click();
  await fakeSignIn(page, { name: "Maya Tan", email });
  await expect(page.getByRole("heading", { name: "Send Otie one message" })).toBeVisible();

  await page.context().clearCookies();
  await page.goto("/signin");
  await page.getByRole("link", { name: "Continue with Microsoft" }).click();
  await fakeSignIn(page, { name: "Maya Tan", email, unverified: true });
  await expect(page.getByRole("heading", { name: "Send Otie one message" })).toBeVisible();
  await page.goto("/account");
  // A separate account, signed in with Microsoft only.
  await expect(page.getByText(`You sign in with Microsoft (${email}).`)).toBeVisible();

  // Sign out everywhere ends this session too.
  await page.getByRole("button", { name: "Sign out everywhere" }).click();
  await page.goto("/account");
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
});
