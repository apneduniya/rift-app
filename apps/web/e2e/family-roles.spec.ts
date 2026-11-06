import { createHash } from "node:crypto";
import { uuidv7 } from "@rift/core";
import { expect, type Page, test } from "@playwright/test";
import pg from "pg";
import { adminUrl, seedAll } from "./visual-seed";

/**
 * Roles on Family and access (ADR-0035) in a real browser against the production build: invite
 * an adult, make an adult a co-admin, a co-admin an adult, and hand the family to a co-admin,
 * each checked in the database. Run with VISUAL_SPEC=e2e/family-roles.spec.ts scripts/e2e/visual.sh.
 * Fictional people only.
 */
let session = "";
let maya = "";
let household = "";
let arjunMember = "";
let kabirMember = "";

async function q<T extends Record<string, unknown>>(text: string, values: unknown[] = []) {
  const c = new pg.Client({ connectionString: adminUrl });
  await c.connect();
  try {
    return (await c.query<T>(text, values)).rows;
  } finally {
    await c.end();
  }
}

const roleOf = async (member: string) =>
  (
    await q<{ role: string }>("select role::text from app.household_members where id = $1", [
      member,
    ])
  )[0]?.role;

/** Open a member's drawer, press a role button, then confirm in its dialog. */
async function confirmIn(page: Page, member: string, button: string) {
  await page.goto(`/family?member=${member}`);
  await page.getByRole("button", { name: button, exact: true }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: button, exact: true }).click();
  await page.waitForURL(new RegExp(`member=${member}`));
}

test.beforeAll(async () => {
  test.setTimeout(300_000);
  session = await seedAll();
  const [me] = await q<{ user_id: string; household_id: string }>(
    `select m.user_id, m.household_id from app.web_sessions s
     join app.household_members m on m.user_id = s.user_id where s.token_hash = $1`,
    [createHash("sha256").update(session).digest("hex")],
  );
  if (!me) throw new Error("no session for the seeded parent");
  maya = me.user_id;
  household = me.household_id;
  const [co] = await q<{ id: string }>(
    "select id from app.household_members where household_id = $1 and role = 'co_admin'",
    [household],
  );
  arjunMember = co?.id ?? "";
  // A grown-up in the family: an adult with their own chat.
  const kabir = uuidv7();
  kabirMember = uuidv7();
  await q(
    "insert into app.users (id, display_name, time_zone, status, onboarding_step) values ($1, 'Kabir Rao', 'Asia/Singapore', 'active', null)",
    [kabir],
  );
  await q(
    "insert into app.household_members (id, household_id, user_id, role) values ($1, $2, $3, 'adult')",
    [kabirMember, household, kabir],
  );
});

test("invites an adult, promotes, demotes and hands the family over", async ({ page, baseURL }) => {
  await page.context().addCookies([{ name: "rift_session", value: session, url: baseURL ?? "" }]);

  await page.goto("/family?invite=1");
  await page.getByLabel("Their name").fill("Zara");
  await page.getByRole("radio", { name: "Adult" }).check();
  await expect(page.getByText("without the parents' pages")).toBeVisible();
  await page.getByRole("button", { name: "Make the invite link" }).click();
  await expect(page.getByText("Zara’s invite link")).toBeVisible();
  expect(
    await q(
      "select role::text from app.household_invites where household_id = $1 and invitee_name = 'Zara'",
      [household],
    ),
  ).toEqual([{ role: "adult" }]);

  await confirmIn(page, kabirMember, "Make a co-admin");
  await expect.poll(() => roleOf(kabirMember)).toBe("co_admin");

  await confirmIn(page, arjunMember, "Make an adult");
  await expect.poll(() => roleOf(arjunMember)).toBe("adult");

  await confirmIn(page, kabirMember, "Make owner");
  await expect.poll(() => roleOf(kabirMember)).toBe("admin");
  expect(
    await q<{ role: string }>("select role::text from app.household_members where user_id = $1", [
      maya,
    ]),
  ).toEqual([{ role: "co_admin" }]);

  // The owner now: no role buttons, and they can't be removed.
  await page.goto(`/family?member=${kabirMember}`);
  await expect(page.getByText("The owner can’t be removed.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Make an adult" })).toHaveCount(0);
});
