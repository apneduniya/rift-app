import { uuidv7 } from "@rift/core";
import { expect, test } from "@playwright/test";
import pg from "pg";
import { fakeSignIn, shot, watchCsp } from "./helpers";

/**
 * "Here is what I learned" (/start/profile, ADR-0023) against a running portal and its database:
 * live progress while the scan reads, the items it found appearing when it finishes, Yes / Edit /
 * Remove, the automation switches, Save → child profile, private facts and routines, and the
 * family step filled in from the confirmed partner. The scan itself (worker, toolhost, box) is
 * faked by writing its rows the way it does. Needs RIFT_E2E_DATABASE_URL (the migration role).
 * Fictional people only.
 */
const dbUrl = process.env["RIFT_E2E_DATABASE_URL"];
test.skip(!dbUrl, "RIFT_E2E_DATABASE_URL is not set");

const run = Math.random().toString(36).slice(2, 7);

async function sql<T = Record<string, unknown>>(text: string, values: unknown[] = []) {
  const client = new pg.Client({ connectionString: dbUrl });
  await client.connect();
  try {
    return (await client.query(text, values)).rows as T[];
  } finally {
    await client.end();
  }
}

const candidate = async (
  userId: string,
  scanId: string,
  kind: string,
  details: object,
  sources: number,
  quote: string,
) => {
  const id = uuidv7();
  const name = (details as { name: string }).name.toLowerCase();
  await sql(
    "insert into app.profile_candidates (id, user_id, scan_id, kind, key, details) values ($1, $2, $3, $4, $5, $6)",
    [id, userId, scanId, kind, `${kind}:${name}`, JSON.stringify({ kind, ...details })],
  );
  for (let i = 0; i < sources; i++)
    await sql(
      "insert into app.profile_candidate_sources (candidate_id, user_id, account, source_type, source_id, quote) values ($1, $2, 'maya@example.com', 'mail', $3, $4)",
      [id, userId, `${kind}-${i}`, i === 0 ? quote : null],
    );
};

test("What I learned: progress, review, save, and the family step filled in", async ({ page }) => {
  const csp = watchCsp(page);
  const email = `maya.profile.${run}@example.com`;
  await page.goto("/start");
  await page.getByRole("link", { name: "Continue with Google" }).click();
  await fakeSignIn(page, { name: "Maya Tan", email });
  await expect(page.getByRole("heading", { name: "Send Otie one message" })).toBeVisible();

  // Skip ahead to step 5 with a scan that is reading (what the worker records as it goes).
  const [me] = await sql<{ user_id: string }>(
    "select user_id from app.user_emails where email = $1",
    [email],
  );
  const userId = me?.user_id ?? "";
  const scanId = uuidv7();
  await sql("update app.users set onboarding_step = 'profile' where id = $1", [userId]);
  await sql(
    "insert into app.profile_scans (id, user_id, status, mails_read, events_read) values ($1, $2, 'reading', 37, 4)",
    [scanId, userId],
  );

  await page.goto("/start/profile");
  await expect(page.getByRole("heading", { name: "Here is what I learned" })).toBeVisible();
  await expect(
    page.getByText(/Reading the last 90 days: 37 mails and 4 calendar events/),
  ).toBeVisible();
  await shot(page, "p05-scanning");

  // The scan finishes (profile_report's rows); the page picks it up by itself.
  await candidate(
    userId,
    scanId,
    "child",
    { name: "Aarav", school_level: "Sec 2", school: "Raffles Institution", platforms: ["SLS"] },
    14,
    "Dear parent of Aarav",
  );
  await candidate(userId, scanId, "partner", { name: "Arjun" }, 3, "Arjun and I");
  await candidate(
    userId,
    scanId,
    "key_contact",
    { name: "Mrs Lim", role: "tutor", for: "Aarav" },
    2,
    "Mrs Lim",
  );
  await candidate(userId, scanId, "work", { name: "Acme" }, 5, "Acme HR");
  await sql(
    "update app.profile_scans set status = 'ready', mails_read = 212, events_read = 31, bill_mails = 2, travel_items = 1 where id = $1",
    [scanId],
  );
  const aarav = page.getByRole("listitem").filter({ hasText: "Aarav" }).first();
  await expect(aarav).toContainText("found in 14 mails", { timeout: 15_000 });
  await expect(aarav).toContainText("Sec 2 · Raffles Institution · SLS");
  await shot(page, "p05-found");

  await page.getByRole("button", { name: "Yes, Aarav is right" }).click();
  await page.getByRole("button", { name: "Yes, Arjun is right" }).click();
  await page.getByRole("button", { name: "Edit Mrs Lim" }).click();
  await page.getByLabel("Who they are").fill("maths tutor");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "Mrs Lim" })).toContainText(
    "maths tutor",
  );
  await page.getByRole("button", { name: "Remove Acme" }).click();
  await expect(page.getByRole("button", { name: "Undo for Acme" })).toBeVisible();

  // Three on by default, homework check off; turn it on.
  for (const name of [
    "School mail to the family calendar",
    "Bills due in 3 days",
    "Trip page from booking mail",
  ])
    await expect(page.getByRole("switch", { name })).toBeChecked();
  await page.getByRole("switch", { name: "Homework check" }).check();
  await shot(page, "p05-reviewed");
  await page.getByRole("button", { name: "Save and continue" }).click();
  await expect(page.getByRole("heading", { name: "How should I talk to you?" })).toBeVisible({
    timeout: 20_000,
  });

  const children = await sql<{ display_name: string; school_level: string }>(
    "select display_name, school_level from app.household_members where household_id = (select household_id from app.household_members where user_id = $1) and role = 'child_profile'",
    [userId],
  );
  expect(children).toEqual([{ display_name: "Aarav", school_level: "Sec 2" }]);
  const facts = await sql<{ statement: string }>(
    "select statement from app.memory_facts where owner_user_id = $1 and status = 'confirmed' order by statement",
    [userId],
  );
  expect(facts.map((f) => f.statement)).toEqual([
    "Aarav is my child, Sec 2, at Raffles Institution. School platforms: SLS.",
    "Arjun is my partner.",
    "Mrs Lim is our maths tutor (Aarav).",
  ]);
  const routines = await sql<{ template_slug: string }>(
    "select template_slug from app.routines where user_id = $1 order by template_slug",
    [userId],
  );
  expect(routines.map((r) => r.template_slug)).toEqual([
    "bills-due",
    "homework-check",
    "school-mail-calendar",
    "trip-page",
  ]);

  // Step 7: Aarav is a profile already; the co-admin row is Arjun, filled in.
  await sql("update app.users set onboarding_step = 'family' where id = $1", [userId]);
  await page.goto("/start/family");
  await expect(page.getByText("Child · profile you manage")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("Arjun · co-admin")).toBeVisible();
  await expect(page.locator("#invite-co_admin")).toHaveValue("Arjun");
  await shot(page, "p07-family-prefilled");
  expect(csp).toEqual([]);
});
