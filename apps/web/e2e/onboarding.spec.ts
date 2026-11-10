import { expect, test } from "@playwright/test";
import { fakeSignIn, sendLinkMessage, shot, watchCsp } from "./helpers";

/**
 * Otie sign-up in dev mode (fake Google/Microsoft, fake plan and apps): Flow A for the parent who
 * starts the family, then Flow C for a child who opens their invite, then the expired-invite page.
 * Run against the dev stack (scripts/dev/up.sh) or a portal of your own (see helpers.ts).
 */
const run = Math.random().toString(36).slice(2, 7);

test("Flow A, then Flow C: a parent starts the family and a child joins", async ({
  page,
  context,
  browser,
}) => {
  const csp = watchCsp(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: /week, school and trips/i })).toBeVisible();
  await shot(page, "a01-home");

  await page.getByRole("link", { name: "Start your family space" }).click();
  await expect(page.getByRole("heading", { name: "Start your family space" })).toBeVisible();
  await shot(page, "a01-start");
  await page.getByRole("link", { name: "Continue with Google" }).click();
  await fakeSignIn(page, { name: "Maya Tan", email: `maya.${run}@example.com` });

  // 2 · WhatsApp
  await expect(page.getByRole("heading", { name: "Send Otie one message" })).toBeVisible();
  await shot(page, "a02-whatsapp");
  await sendLinkMessage(page, context);

  // 3 · Accounts
  await expect(page.getByRole("heading", { name: /Connect your mail and calendars/ })).toBeVisible({
    timeout: 20_000,
  });
  await page.getByRole("link", { name: "Add Gmail and Google Calendar" }).click();
  // One tap connects both: Gmail, then Google Calendar straight after (the dev connector has no
  // addresses, so each shows as its own row).
  await expect(page.getByText("Connected")).toHaveCount(2);
  await shot(page, "a03-accounts");
  await page.getByRole("button", { name: "Continue" }).click();

  // 4 · AI plan (dev shortcut unless RIFT_E2E_REAL_BOX=1)
  await expect(page.getByRole("heading", { name: "Bring your AI plan" })).toBeVisible();
  const claude = page.getByRole("region", { name: /Anthropic/ });
  if (process.env["RIFT_E2E_REAL_BOX"] === "1") {
    await claude.getByRole("button", { name: "Connect Claude" }).click();
  } else {
    await page.getByRole("button", { name: "Claude already connected" }).click();
  }
  await expect(claude.getByText(/Connected/)).toBeVisible({ timeout: 30_000 });
  await page.getByText("Share with my family").click();
  await shot(page, "a04-ai");
  await page.getByRole("button", { name: "Continue" }).click();

  // 5 · What I learned: the scan may still be running (or not started without a worker), so
  // carry on; e2e/profile.spec.ts covers the review itself.
  await expect(page.getByRole("heading", { name: "Here is what I learned" })).toBeVisible();
  await page.getByRole("button", { name: /Carry on, I.ll look later|Skip for now/ }).click();

  // 6 · Personality and colour
  await expect(page.getByRole("heading", { name: "How should I talk to you?" })).toBeVisible();
  await page.getByLabel(/Warm/).check();
  await page.getByRole("radio", { name: "Coral" }).check();
  await shot(page, "a06-personality");
  await page.getByRole("button", { name: "Continue" }).click();

  // 7 · Family: a child with a phone, and a young child's profile
  await expect(page.getByRole("heading", { name: "Bring in your family" })).toBeVisible();
  await page.getByText("A child with a phone", { exact: true }).click();
  await page.locator("#invite-child").fill("Aarav");
  await page.getByRole("button", { name: "Make link" }).last().click();
  const link = page.locator("p.font-mono");
  await expect(link).toContainText("/join/");
  const invite = (await link.textContent()) ?? "";
  await shot(page, "a07-family-link");
  await page.getByText("A young child without a phone", { exact: true }).click();
  await page.locator("#pname-new").fill("Ethan");
  await page.locator("#page-new").fill("5");
  await page.getByRole("button", { name: "Add profile" }).click();
  await expect(page.getByText("Child · profile you manage")).toBeVisible();
  await page.getByLabel(/family.s name/).fill("The Tans");
  await shot(page, "a07-family");
  await page.getByRole("button", { name: "Continue" }).click();

  // 8 · School logins (coming soon) → done
  await expect(page.getByRole("heading", { name: /school logins/ })).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: /You.re all set, Maya/ })).toBeVisible();
  await shot(page, "a09-done");
  expect(csp).toEqual([]);

  // Flow C: the child opens the link in their own browser.
  const child = await browser.newContext();
  const kid = await child.newPage();
  await kid.goto(new URL(invite).pathname);
  await expect(kid.getByRole("heading", { name: "You belong here, Aarav." })).toBeVisible();
  await expect(kid.getByText(/invited you to The Tans as a child member/)).toBeVisible();
  await shot(kid, "c01-invite");
  await kid.getByRole("button", { name: "Accept with Microsoft" }).click();
  await fakeSignIn(kid, { name: "Aarav Tan", email: `aarav.${run}@example.com` });
  await expect(kid.getByRole("heading", { name: "Send Otie one message" })).toBeVisible();
  await expect(kid.getByText("2 of 4")).toBeVisible();
  await sendLinkMessage(kid, child);
  await expect(kid.getByRole("heading", { name: "How should I talk to you?" })).toBeVisible({
    timeout: 20_000,
  });
  await expect(kid.getByText("Friendly study buddy")).toBeVisible();
  // Maya's colour is taken.
  await expect(kid.getByRole("radio", { name: /Coral/ })).toBeDisabled();
  await kid.getByRole("radio", { name: "Amber" }).check();
  await kid.getByRole("button", { name: "Continue" }).click();
  await expect(kid.getByRole("heading", { name: /You.re all set, Aarav/ })).toBeVisible();

  // The link is used: a second person can't reuse it.
  const again = await (await browser.newContext()).newPage();
  await again.goto(new URL(invite).pathname);
  await expect(again.getByRole("heading", { name: "This invite has been used" })).toBeVisible();

  // Family and access shows everyone with their roles.
  await page.goto("/family");
  await expect(page.getByRole("heading", { name: "Family and access" })).toBeVisible();
  await expect(page.getByText("Child · own chat")).toBeVisible();
  await shot(page, "f01-family");
  await child.close();
});

test("an unknown invite link says so", async ({ page }) => {
  await page.goto(`/join/${"x".repeat(43)}`);
  await expect(page.getByRole("heading", { name: "This invite link doesn't work" })).toBeVisible();
});

test("signed-out pages: sign in with Google or Microsoft", async ({ page }) => {
  await page.goto("/signin");
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Continue with Google" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Continue with Microsoft" })).toBeVisible();
  await shot(page, "s01-signin");
});
