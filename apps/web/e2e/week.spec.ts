import { uuidv7 } from "@rift/core";
import { signServiceToken } from "@rift/tools";
import { expect, type Page, test } from "@playwright/test";
import pg from "pg";
import { fakeSignIn, shot, watchCsp } from "./helpers";

/**
 * Family Week (/p/week, ADR-0022) against a running portal and its database: signed out → sign
 * in → back on the page; owners in colour; a busy/free block shows "Busy" and never its title; a
 * child profile can own an item; the stale notice; someone in no family gets "private"; token
 * pages still work without a session. Week data is seeded through the same database functions
 * the toolhost uses. Needs RIFT_E2E_DATABASE_URL (the migration role). Fictional people only.
 */
const dbUrl = process.env["RIFT_E2E_DATABASE_URL"];
test.skip(!dbUrl, "RIFT_E2E_DATABASE_URL is not set");

const run = Math.random().toString(36).slice(2, 7);

async function sql<T = Record<string, unknown>>(steps: Array<[string, unknown[]]>): Promise<T[]> {
  const client = new pg.Client({ connectionString: dbUrl });
  await client.connect();
  try {
    let rows: T[] = [];
    for (const [text, values] of steps) rows = (await client.query(text, values)).rows as T[];
    return rows;
  } finally {
    await client.end();
  }
}

const at = (days: number, h: number, m = 0) => {
  const d = new Date(Date.now() + days * 864e5);
  d.setUTCHours(h, m, 0, 0);
  return d.toISOString();
};

/** Stores one account's events as its owner, as the toolhost's refresh does. */
const store = (
  user: string,
  toolkit: string,
  account: string,
  items: object[],
): [string, unknown[]][] => [
  ["select set_config('app.user_id', $1, false)", [user]],
  [
    "select app_private.week_store_account($1, $2, now() - interval '1 day', now() + interval '8 days', true, $3::jsonb)",
    [toolkit, account, JSON.stringify(items)],
  ],
  ["select set_config('app.user_id', '', false)", []],
];

async function seedFamily(mayaEmail: string) {
  const [maya] = await sql<{ user_id: string; household_id: string }>([
    [
      `select m.user_id, m.household_id from app.user_emails e
       join app.household_members m on m.user_id = e.user_id where e.email = $1`,
      [mayaEmail],
    ],
  ]);
  if (!maya) throw new Error("Maya has no family");
  const arjun = uuidv7();
  await sql([
    ["insert into app.users (id, display_name, status) values ($1, 'Arjun', 'active')", [arjun]],
    ["update app.household_members set colour = 'coral' where user_id = $1", [maya.user_id]],
    // Her own chat with Otie: a handover from the page runs as in it (fictional number).
    [
      "insert into app.conversations (id, channel, external_chat_id, user_id, last_message_at) values ($1, 'whatsapp', $2, $3, now())",
      [uuidv7(), `+9993${Math.floor(Math.random() * 1e7)}`, maya.user_id],
    ],
    [
      "insert into app.household_members (id, household_id, user_id, role, colour) values ($1, $2, $3, 'co_admin', 'sky')",
      [uuidv7(), maya.household_id, arjun],
    ],
    [
      "insert into app.household_members (id, household_id, role, display_name, colour) values ($1, $2, 'child_profile', 'Ethan', 'gold')",
      [uuidv7(), maya.household_id],
    ],
    [
      `insert into app.connected_accounts (id, user_id, provider, provider_account_id, email, toolkit, external_account_id, sharing, scopes)
       values ($1, $2, 'composio', $3, $4, 'googlecalendar', $3, 'family_items', '{}'),
              ($5, $6, 'composio', $7, $8, 'outlook', $7, 'busy_free', '{}')`,
      [
        uuidv7(),
        maya.user_id,
        `ca_${run}_m`,
        mayaEmail,
        uuidv7(),
        arjun,
        `ca_${run}_a`,
        `arjun.${run}@work.example.org`,
      ],
    ],
    ...store(maya.user_id, "googlecalendar", mayaEmail, [
      { id: "swim", title: "Swim pickup, Ethan", starts_at: at(1, 8), ends_at: at(1, 8, 30) },
      { id: "call", title: "Teams call", starts_at: at(1, 7, 30), ends_at: at(1, 9) },
      { id: "ptm", title: "PTM", starts_at: at(2, 10), ends_at: at(2, 11) },
    ]),
    ...store(arjun, "outlook", `arjun.${run}@work.example.org`, [
      { id: "board", title: "Board meeting with Acme", starts_at: at(1, 2), ends_at: at(1, 3) },
    ]),
  ]);
  return { ...maya, arjun };
}

const visible = (page: Page, text: string | RegExp) => page.getByText(text).locator("visible=true");

test("Family Week: sign in back to the page, owners, busy blocks, handover to a profile", async ({
  page,
}) => {
  const csp = watchCsp(page);
  const email = `maya.week.${run}@example.com`;
  await page.goto("/p/week");
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
  await page.getByRole("link", { name: "Continue with Google" }).click();
  await fakeSignIn(page, { name: "Maya Chauhan", email });
  await expect(page).toHaveURL(/\/p\/week$/);
  await expect(page.getByRole("heading", { name: "This week", exact: true })).toBeVisible();

  const family = await seedFamily(email);
  // Force the background refresh path: seeded snapshots must survive a worker sweep.
  const toolhost = process.env["RIFT_E2E_TOOLHOST_URL"];
  const key = process.env["RIFT_E2E_TURN_TOKEN_KEY"];
  if (toolhost && key) {
    const token = await signServiceToken(
      { job: "week_refresh", householdId: family.household_id },
      key,
    );
    const refresh = await page.request.post(`${toolhost}/jobs`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(refresh.status()).toBe(503);
  }
  // The last look was an hour ago: everything seeded since is in the strip.
  await sql([
    [
      "update app.week_views set seen_at = now() - interval '1 hour' where user_id = $1",
      [family.user_id],
    ],
  ]);
  // Desktop: the seven days as columns (phones show one day at a time).
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.reload();
  await expect(page.getByRole("heading", { name: "Changed since you last looked" })).toBeVisible();
  await expect(page.getByRole("list", { name: "This week" })).toBeVisible();
  const swim = page.getByRole("link", { name: /^Swim pickup, Ethan, .*, Maya\./ });
  await expect(swim).toBeVisible();
  await expect(page.getByRole("link", { name: /^Busy, .*, Arjun$/ })).toBeVisible();
  await expect(page.locator("body")).not.toContainText("Acme");
  await expect(
    visible(page, /Swim pickup, Ethan clashes with Maya's other plans\. Arjun is free\./),
  ).toBeVisible();
  await expect(page.getByRole("group", { name: "Show items for" })).toContainText("Maya");
  await shot(page, "week-1");

  // Give the pickup to Ethan (a child profile) from its drawer: owner, colour and "was Maya's".
  await swim.click();
  const drawer = page.getByRole("dialog", { name: "Swim pickup, Ethan" });
  await expect(drawer).toContainText("Maya's Google Calendar");
  await drawer.getByRole("radio", { name: /Ethan/ }).check();
  await drawer.getByRole("button", { name: "Give it to Ethan" }).click();
  await expect(drawer.getByRole("status").last()).toContainText(/Done/);
  await page.goto("/p/week");
  const given = page.getByRole("link", { name: /^Swim pickup, Ethan, .*, Ethan\./ });
  await expect(given).toContainText(/was Maya.s/);
  await expect(visible(page, /needs a grown-up to do it/)).toBeVisible();

  // Arjun's work calendar failed to read: the page says so and keeps what it had.
  await sql([
    ["update app.week_sources set last_error_at = now() where user_id = $1", [family.arjun]],
  ]);
  await page.reload();
  await expect(page.getByText(/Couldn.t update Arjun's Outlook just now/)).toBeVisible();
  await expect(page.getByRole("link", { name: /^Busy, / })).toBeVisible();
  await shot(page, "week-2");
  expect(csp).toEqual([]);
});

test("someone in no family gets the private page; token pages need no session", async ({
  page,
}) => {
  const email = `olu.week.${run}@example.com`;
  await page.goto("/signin?next=week");
  await page.getByRole("link", { name: "Continue with Google" }).click();
  await fakeSignIn(page, { name: "Olu Ade", email });
  await expect(page).toHaveURL(/\/p\/week$/);
  // Olu has a family of his own (empty), never anyone else's.
  await expect(page.locator("body")).not.toContainText("Swim pickup");
  await sql([
    [
      "delete from app.household_members where user_id = (select user_id from app.user_emails where email = $1)",
      [email],
    ],
  ]);
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "This page is private to its family." }),
  ).toBeVisible();

  await page.context().clearCookies();
  const token = await page.request.get(`/p/${"x".repeat(43)}`);
  expect(token.status()).toBe(404);
  expect(await token.text()).toContain("expired");
  expect(token.headers()["content-security-policy"]).toContain("default-src 'none'");
});
