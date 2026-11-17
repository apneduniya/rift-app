import { uuidv7 } from "@rift/core";
import { expect, test } from "@playwright/test";
import pg from "pg";
import { fakeSignIn, shot, watchCsp } from "./helpers";

/**
 * A child's School page (/p/school/:child, ADR-0024) against a running portal and its database:
 * signed out → sign in → back on the page; due, late, tests, forms ("only you can sign"), grades
 * and dates, each with its source; a calendar link that failed shows as not updated; someone
 * outside the family gets "private" (a child's own-page-only view is in lib/school.test.ts); a
 * parent adds a calendar link
 * in Family settings and never sees it again. Items are seeded through the same database functions
 * the toolhost uses. Needs RIFT_E2E_DATABASE_URL (the migration role); the portal needs
 * SCHOOL_FEED_DEV_KEY for the settings step. Fictional people only.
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

const inDays = (n: number) => new Date(Date.now() + n * 864e5).toISOString();

/** Files items as `user` from one source, as the toolhost does after the model read them. */
const file = (
  user: string,
  child: string,
  kind: "mail" | "chat",
  label: string,
  items: object[],
): Array<[string, unknown[]]> => {
  const source = uuidv7();
  return [
    // Mail items come only from an email the parent's run noted (ADR-0024).
    ...(kind === "mail"
      ? ([
          [
            `insert into app.school_mail_seen (id, household_id, user_id, toolkit, account, message_id, label, status)
             select $1::uuid, m.household_id, $2, 'gmail', 'maya@example.com', $1::text, $3, 'done'
             from app.household_members m where m.user_id = $2`,
            [source, user, label],
          ],
        ] as Array<[string, unknown[]]>)
      : []),
    ["select set_config('app.user_id', $1, false)", [user]],
    [
      "select app_private.school_file_items($1, $2::app.school_source_kind, $3, $4, null, $5::jsonb)",
      [child, kind, source, label, JSON.stringify(items)],
    ],
    ["select set_config('app.user_id', '', false)", []],
  ];
};

async function seedFamily(mayaEmail: string) {
  const [maya] = await sql<{ user_id: string; household_id: string }>([
    [
      `select m.user_id, m.household_id from app.user_emails e
       join app.household_members m on m.user_id = e.user_id where e.email = $1`,
      [mayaEmail],
    ],
  ]);
  if (!maya) throw new Error("Maya has no family");
  const aarav = uuidv7();
  const feed = uuidv7();
  await sql([
    // Reserve this seeded snapshot before creating sources; real sweeps must not replace it.
    [
      `insert into app.live_pages (household_id, kind, refresh_claimed_at)
       values ($1, 'school', now()) on conflict (household_id, kind)
       do update set refresh_claimed_at = now()`,
      [maya.household_id],
    ],
    // Maya finished sign-up (Family settings are for families past it).
    [
      "update app.users set status = 'active', onboarding_step = null where id = $1",
      [maya.user_id],
    ],
    [
      "insert into app.household_members (id, household_id, role, display_name, colour, school_level) values ($1, $2, 'child_profile', 'Aarav', 'sage', 'Sec 2')",
      [aarav, maya.household_id],
    ],
    ...file(maya.user_id, aarav, "mail", "Google Classroom email", [
      {
        external_id: "e1",
        kind: "assignment",
        title: "English essay",
        due_at: inDays(2),
        all_day: true,
        status: "due",
      },
      {
        external_id: "e2",
        kind: "assignment",
        title: "Science worksheet",
        due_at: inDays(-1),
        all_day: true,
        status: "late",
      },
    ]),
    ...file(maya.user_id, aarav, "chat", "Photo sent to Otie, 1 Nov", [
      { external_id: "p1", kind: "form", title: "Zoo trip consent", sign_in: "Parents Gateway" },
      { external_id: "p2", kind: "grade", title: "Maths WA1", grade: "18 / 25" },
    ]),
    [
      `insert into app.school_feeds (id, household_id, child_member_id, url_envelope, url_hash, host, last_ok_at, last_error_at, last_error)
       values ($1, $2, $3, '{"v":1}', $4, 'school.example.org', now() - interval '2 days', now(), 'timeout')`,
      [feed, maya.household_id, aarav, `${run}`.padEnd(64, "0")],
    ],
    [
      "select app_private.school_store_feed($1, true, null, $2::jsonb)",
      [
        feed,
        JSON.stringify([
          {
            external_id: `${feed}|wa2`,
            kind: "test",
            title: "Maths WA2",
            due_at: inDays(3),
            all_day: true,
          },
        ]),
      ],
    ],
    // The last read failed after that good one: the page keeps it and says so.
    [
      "update app.school_feeds set last_error_at = now() + interval '1 second' where id = $1",
      [feed],
    ],
  ]);
  return { ...maya, aarav };
}

test("School page: sign in back to the page, sections with sources, stale link, settings", async ({
  page,
}) => {
  const csp = watchCsp(page);
  const email = `maya.school.${run}@example.com`;
  await page.goto("/p/school/aarav");
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
  await page.getByRole("link", { name: "Continue with Google" }).click();
  await fakeSignIn(page, { name: "Maya Chauhan", email });
  await expect(page).toHaveURL(/\/p\/school\/aarav$/);
  // No Aarav in Maya's family yet: private, never anyone else's child.
  await expect(
    page.getByRole("heading", { name: "This page is private to its family." }),
  ).toBeVisible();

  const family = await seedFamily(email);
  const due = await sql<{ household_id: string }>([
    ["select * from app_private.school_due_refreshes(1000)", []],
  ]);
  expect(due.map((row) => row.household_id)).not.toContain(family.household_id);
  await page.reload();
  await expect(page).toHaveTitle(/^School/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Aarav");
  const section = (name: string) => page.getByRole("region", { name });
  await expect(section("Due and late")).toContainText("Science worksheet");
  await expect(section("Due and late")).toContainText("English essay");
  await expect(section("Due and late")).toContainText("Source: Google Classroom email");
  await expect(section("Sources")).toContainText("school.example.org calendar");
  // The filter: only late work, then all again.
  await page.getByRole("link", { name: /Late$/ }).click();
  await expect(page).toHaveURL(/\?show=late$/);
  await expect(section("Due and late")).not.toContainText("English essay");
  await page.getByRole("link", { name: /All$/ }).click();
  await expect(section("Tests")).toContainText("Maths WA2");
  await expect(section("Tests")).toContainText("school.example.org calendar");
  await expect(section("Tests")).toContainText("not updated");
  await expect(section("Forms to sign")).toContainText("Parents Gateway · only you can sign");
  await expect(section("Grades")).toContainText("18 / 25");
  await expect(
    page.getByText(/Couldn.t read the school.example.org calendar just now/),
  ).toBeVisible();
  await expect(page.getByRole("status").first()).toContainText(/Not updated yet|Updated/);
  await sql([
    [
      "update app.live_pages set refresh_requested_at = null where household_id = $1 and kind = 'school'",
      [family.household_id],
    ],
  ]);
  await page.getByRole("button", { name: "Refresh" }).click();
  await expect
    .poll(async () => {
      const [state] = await sql<{ requested: boolean }>([
        [
          "select refresh_requested_at is not null as requested from app.live_pages where household_id = $1 and kind = 'school'",
          [family.household_id],
        ],
      ]);
      return state?.requested;
    })
    .toBe(true);
  await expect(page.getByRole("status").first()).toContainText("refreshing");
  await shot(page, "school-1");

  await page.goto("/family");
  const school = page.getByRole("region", { name: "School" });
  await expect(school).toContainText("school.example.org calendar");
  await school
    .getByLabel("Add a calendar link for Aarav")
    .fill(`webcal://cal.example.net/aarav-${run}-secret.ics`);
  await school.getByRole("button", { name: "Save link" }).click();
  await expect(school.getByText(/Saved\. Otie reads it within a minute/)).toBeVisible();
  await page.reload();
  await expect(page.getByRole("region", { name: "School" })).toContainText(
    "cal.example.net calendar",
  );
  await expect(page.locator("body")).not.toContainText(`${run}-secret`);
  await shot(page, "school-settings");

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/p/school/aarav");
  await shot(page, "school-desktop");
  expect(csp).toEqual([]);
});

test("someone outside the family gets the private page", async ({ page }) => {
  await page.goto("/signin?next=school-aarav");
  await page.getByRole("link", { name: "Continue with Google" }).click();
  await fakeSignIn(page, { name: "Olu Ade", email: `olu.school.${run}@example.com` });
  await expect(page).toHaveURL(/\/p\/school\/aarav$/);
  await expect(
    page.getByRole("heading", { name: "This page is private to its family." }),
  ).toBeVisible();
  await expect(page.locator("body")).not.toContainText("English essay");
});
