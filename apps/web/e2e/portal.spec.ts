import { createHash, randomBytes } from "node:crypto";
import { uuidv7 } from "@rift/core";
import { createDatabase, recordInbound, withSystem } from "@rift/db";
import { type AppsClient, callTool, type ToolContext, v1Tools } from "@rift/tools";
import { expect, test } from "@playwright/test";
import pg from "pg";
import { shot } from "./helpers";

/**
 * Home, Approvals and Connections (MVP scope Part 6 C) against a running portal and toolhost that
 * share a database: the portal with fake apps, the toolhost with TOOLHOST_DEV_FAKE_APPS=1 and the
 * same PORTAL_ACTION_KEY. Seeds a signed-up person straight into the database (fictional data):
 *   RIFT_E2E_DATABASE_URL      migration role (seeding)
 *   RIFT_E2E_APP_DATABASE_URL  rift_app (cards and actions made through the real tool code)
 */
const adminUrl = process.env["RIFT_E2E_DATABASE_URL"];
const appUrl = process.env["RIFT_E2E_APP_DATABASE_URL"];
test.skip(!adminUrl || !appUrl, "needs RIFT_E2E_DATABASE_URL and RIFT_E2E_APP_DATABASE_URL");

const EMAIL = "maya.portal@example.com";

/** The portal's fake-connected Gmail and Google Calendar, as the toolhost's dev apps see them. */
const apps: AppsClient = {
  async accounts(_u, toolkits) {
    return (["gmail", "googlecalendar"] as const)
      .filter((t) => toolkits.includes(t))
      .map((toolkit) => ({ label: EMAIL, provider: "google", toolkit, sharing: "busy_free" }));
  },
  async execute() {
    return { ok: true, data: { id: `seed-${uuidv7()}` } };
  },
};

async function seedPerson(): Promise<{ token: string }> {
  const userId = uuidv7();
  const household = uuidv7();
  const token = randomBytes(32).toString("base64url");
  const phone = `+9995${Math.floor(Math.random() * 1e7)}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    await admin.query(
      "insert into app.users (id, display_name, time_zone, status, onboarding_step) values ($1, 'Maya Tan', 'Asia/Singapore', 'active', null)",
      [userId],
    );
    await admin.query("insert into app.households (id) values ($1)", [household]);
    await admin.query(
      "insert into app.household_members (id, household_id, user_id, role, colour, style) values ($1, $2, $3, 'admin', 'sky', 'warm')",
      [uuidv7(), household, userId],
    );
    await admin.query(
      "insert into app.web_sessions (id, user_id, token_hash, expires_at) values ($1, $2, $3, now() + interval '1 day')",
      [uuidv7(), userId, createHash("sha256").update(token).digest("hex")],
    );
    await admin.query(
      "insert into app.channel_identities (id, user_id, channel, external_id, verified_at) values ($1, $2, 'whatsapp', $3, now())",
      [uuidv7(), userId, phone],
    );
    for (const toolkit of ["gmail", "googlecalendar"])
      await admin.query(
        "insert into app.connected_accounts (id, user_id, provider, provider_account_id, external_account_id, toolkit, email, scopes) values ($1, $2, 'composio', $3, $3, $4, $5, '{}')",
        [uuidv7(), userId, `fake_${toolkit}_${uuidv7()}`, toolkit, EMAIL],
      );
  } finally {
    await admin.end();
  }

  // A chat, a mail card and an event Otie added, made by the real tool code.
  const { db, pool } = createDatabase(appUrl ?? "");
  try {
    const rec = await withSystem(db, (tx) =>
      recordInbound(tx, {
        channel: "whatsapp",
        shard: 0,
        sender: phone,
        channelMessageId: `e2e-${uuidv7()}`,
        text: "hi",
        media: [],
        forwarded: false,
        addressedToRift: true,
        sentAt: new Date(),
      }),
    );
    const ctx: ToolContext = {
      db,
      claims: {
        userId,
        turnId: uuidv7(),
        conversationId: rec?.conversationId ?? "",
        scope: { kind: "private" },
        tainted: false,
        run: { kind: "interactive" },
      },
      now: new Date(),
      timeZone: "Asia/Singapore",
      triggers: [],
      receipts: [],
      apps,
    };
    const tools = v1Tools();
    await callTool(
      tools,
      "mail_send",
      {
        to: ["coach.lim@club.example.com"],
        subject: "Saturday training",
        body: "Ava will be there.",
      },
      ctx,
    );
    await callTool(
      tools,
      "calendar_add_event",
      { title: "Swim pickup", start: "2026-10-21T16:00" },
      ctx,
    );
  } finally {
    await pool.end();
  }
  return { token };
}

test.beforeEach(async ({ context, baseURL }) => {
  const { token } = await seedPerson();
  await context.addCookies([{ name: "rift_session", value: token, url: baseURL ?? "" }]);
});

test("approvals: exactly what will happen, Yes acts once, history below", async ({ page }) => {
  await page.goto("/approvals");
  await expect(page.getByRole("heading", { name: "Waiting for your yes" })).toBeVisible();
  const card = page.getByRole("article", { name: "Saturday training" });
  await expect(card).toContainText("Send mail");
  await expect(
    card.getByRole("definition").filter({ hasText: "coach.lim@club.example.com" }),
  ).toBeVisible();
  await expect(card.getByLabel("Exact text")).toHaveText("Ava will be there.");
  await shot(page, "approvals-pending");
  await card.getByRole("button", { name: "Yes, send" }).click();
  await expect(page.getByText("Nothing is waiting for your yes.")).toBeVisible();
  await page.getByRole("link", { name: /^History/ }).click();
  await expect(page.getByText(/Approved by you here/)).toBeVisible();
  await expect(page.getByText("Done", { exact: true })).toBeVisible();
  await shot(page, "approvals-history");
});

test("home: today, waiting, live pages, and Undo for an event Otie added", async ({ page }) => {
  await page.goto("/home");
  await expect(
    page.getByRole("heading", { name: /Good (morning|afternoon|evening), Maya/ }),
  ).toBeVisible();
  const waiting = page.locator("#waiting");
  await expect(waiting.getByRole("heading", { name: "Saturday training" })).toBeVisible();
  await expect(waiting.getByRole("button", { name: "Yes, send" })).toBeVisible();
  await expect(waiting.getByRole("link", { name: "Details" })).toHaveAttribute(
    "href",
    /\/approvals\?focus=/,
  );
  await expect(page.locator("#pages").getByRole("link", { name: /^Family Week/ })).toHaveAttribute(
    "href",
    "/p/week",
  );
  await expect(page.getByText(/Added “Swim pickup”/)).toBeVisible();
  await shot(page, "home");
  // Removing an event always asks first (calendar.delete_own): Undo makes the request, and a yes
  // on Approvals removes it.
  await page.getByRole("button", { name: /Undo: Added “Swim pickup”/ }).click();
  await expect(page.getByText(/Undoing this needs your yes first/)).toBeVisible();
  await page.goto("/approvals");
  const card = page
    .getByRole("list", { name: "Waiting for your yes" })
    .getByRole("listitem")
    // The toolhost's dev fake apps don't know the event's details, only its id.
    .filter({ hasText: /Remove “/ });
  await card.getByRole("button", { name: "Yes", exact: true }).click();
  await expect(card).toHaveCount(0);
  await page.goto("/home");
  await expect(page.getByText(/^Removed “/)).toBeVisible();
});

test("connections: remove with a confirm screen that says what happens", async ({ page }) => {
  await page.goto("/connections");
  await expect(page.getByText(EMAIL)).toBeVisible();
  await expect(page.getByText("Gmail · Google Calendar")).toBeVisible();
  await expect(page.getByRole("heading", { name: "AI plan" })).toBeVisible();
  await shot(page, "connections");
  await page.getByRole("link", { name: `Remove ${EMAIL}` }).click();
  await expect(page.getByRole("heading", { name: `Remove ${EMAIL}?` })).toBeVisible();
  await expect(page.getByText(/stops reading Gmail, Google Calendar/)).toBeVisible();
  await shot(page, "connections-remove");
  await page.getByRole("button", { name: "Remove and delete" }).click();
  await expect(page.getByText(`Removed ${EMAIL}. Otie stopped reading it.`)).toBeVisible();
  await expect(page.getByText("No accounts connected.")).toBeVisible();
});

test("settings and automations: the 6pm summary, quiet hours, suggestions", async ({ page }) => {
  await page.goto("/settings");
  await expect(page.getByLabel("Time", { exact: true })).toHaveValue("18:00");
  await page.getByLabel("From", { exact: true }).fill("22:00");
  await page.getByLabel("To", { exact: true }).fill("07:00");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Saved.")).toBeVisible();
  await shot(page, "settings");

  await page.goto("/automations");
  await expect(page.getByRole("switch", { name: "Daily summary" })).toBeChecked();
  await expect(page.getByText("Every day at 6:00 pm")).toBeVisible();
  await page.getByRole("button", { name: "Add Morning brief" }).click();
  await expect(page.getByRole("switch", { name: "Morning brief" })).toBeChecked();
  await expect(page.getByRole("button", { name: "Add Morning brief" })).toHaveCount(0);
  await shot(page, "automations");
});
