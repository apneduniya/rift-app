import { createHash } from "node:crypto";
import { uuidv7 } from "@rift/core";
import { expect, test } from "@playwright/test";
import pg from "pg";
import { adminUrl, seedAll } from "./visual-seed";

/**
 * The Tasks page (ADR-0034) driven in a real browser against the production build: tick a task
 * done, add one, set who handles bills, and turn mail alerts off, each checked in the database.
 * Run with VISUAL_SPEC=e2e/tasks.spec.ts scripts/e2e/visual.sh. Fictional people only.
 */
let session = "";
let maya = "";
let arjun = "";
let household = "";

async function q<T extends Record<string, unknown>>(text: string, values: unknown[] = []) {
  const c = new pg.Client({ connectionString: adminUrl });
  await c.connect();
  try {
    return (await c.query<T>(text, values)).rows;
  } finally {
    await c.end();
  }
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
  const [co] = await q<{ user_id: string }>(
    "select user_id from app.household_members where household_id = $1 and role = 'co_admin'",
    [household],
  );
  arjun = co?.user_id ?? "";
  await q(
    `insert into app.family_tasks (id, household_id, user_id, assignee_user_id, title, area, due_on, amount, currency, source)
     values ($1, $2, $3, $3, 'Pay SP Group electricity bill', 'bills', current_date + 3, 182.40, 'SGD', 'chat')`,
    [uuidv7(), household, maya],
  );
});

test("ticks, adds, sets who handles bills and turns alerts off", async ({ page, baseURL }) => {
  await page.context().addCookies([{ name: "rift_session", value: session, url: baseURL ?? "" }]);
  await page.goto("/tasks");
  await expect(page.getByRole("heading", { name: "Tasks" })).toBeVisible();
  await expect(page.getByText("SGD 182.40")).toBeVisible();

  await page.getByRole("checkbox", { name: "Pay SP Group electricity bill: done" }).check();
  await expect
    .poll(
      async () =>
        (
          await q<{ done: boolean }>(
            "select done_at is not null as done from app.family_tasks where household_id = $1 and title like 'Pay SP%'",
            [household],
          )
        )[0]?.done,
    )
    .toBe(true);
  await page.reload();
  await expect(page.locator("#done")).toContainText("Pay SP Group electricity bill");

  await page.getByLabel("What needs doing").fill("Renew passports");
  await page.getByRole("button", { name: "Add" }).click();
  await expect(page.locator("#open")).toContainText("Renew passports");

  await page.getByLabel("Who handles Bills").selectOption(arjun);
  await expect
    .poll(
      async () =>
        (
          await q<{ user_id: string }>(
            "select user_id from app.family_duties where household_id = $1 and area = 'bills'",
            [household],
          )
        )[0]?.user_id,
    )
    .toBe(arjun);

  await page.getByRole("switch", { name: "Mail alerts" }).click();
  await expect
    .poll(
      async () =>
        (
          await q<{ enabled: boolean }>("select enabled from app.mail_watch where user_id = $1", [
            maya,
          ])
        )[0]?.enabled,
    )
    .toBe(false);
});
