import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { uuidv7 } from "@rift/core";
import { createDatabase, recordInbound, withSystem } from "@rift/db";
import { type AppsClient, callTool, type ToolContext, v1Tools } from "@rift/tools";
import { type Browser, expect, type Page, test } from "@playwright/test";
import pg from "pg";

/**
 * Otie UI acceptance (WP10, docs/design/otie-ui-integration.md §2.6): every route at 1440, 820
 * and 390 wide, under `next build` + `next start` (production CSP), side by side with the
 * approved prototype's same route. Each page must have no CSP violations, no page errors and no
 * sideways overflow. Plus the keyboard and reduced-motion checks the prototype ran.
 *
 * Run through scripts/e2e/visual.sh, which starts a throwaway Postgres and the portal. Env:
 *   RIFT_E2E_DATABASE_URL      migration role (seeding)
 *   RIFT_E2E_APP_DATABASE_URL  rift_app (cards and actions made through the real tool code)
 *   PROTOTYPE_DIR              the reference copy (docs/design/otie-ui-prototype); served from
 *                              files through Playwright, never by the app
 *   VISUAL_OUT                 where screenshots and side-by-side sheets go (default /tmp/otie-visual)
 * Fictional family only (example.com, +999).
 */
const adminUrl = process.env["RIFT_E2E_DATABASE_URL"];
const appUrl = process.env["RIFT_E2E_APP_DATABASE_URL"];
const protoDir = process.env["PROTOTYPE_DIR"];
const OUT = process.env["VISUAL_OUT"] ?? "/tmp/otie-visual";
test.skip(!adminUrl || !appUrl, "needs RIFT_E2E_DATABASE_URL and RIFT_E2E_APP_DATABASE_URL");

const PROTO = "http://otie-prototype.test";
const WIDTHS = [
  { w: 1440, h: 900 },
  { w: 820, h: 1180 },
  { w: 390, h: 844 },
] as const;

interface Route {
  name: string;
  /** Our path (kept exactly: links are already in people's chats). */
  path: string;
  /** The prototype's page, or null where it has none. */
  proto: string | null;
  signedIn: boolean;
  /** Ported to the approved UI already (WP0: Home only); the rest are baselines for their WPs. */
  ported: boolean;
}

const ROUTES: Route[] = [
  { name: "home", path: "/home", proto: "portal.html#/home", signedIn: true, ported: true },
  { name: "ui-kit", path: "/dev/ui", proto: null, signedIn: false, ported: true },
  {
    name: "not-found",
    path: "/no-such-page",
    proto: "portal.html#/nope",
    signedIn: false,
    ported: true,
  },
  {
    name: "approvals",
    path: "/approvals",
    proto: "portal.html#/approvals",
    signedIn: true,
    ported: true,
  },
  {
    name: "approvals-history",
    path: "/approvals?tab=history",
    proto: "portal.html#/approvals",
    signedIn: true,
    ported: true,
  },
  { name: "family", path: "/family", proto: "portal.html#/family", signedIn: true, ported: false },
  {
    name: "connections",
    path: "/connections",
    proto: "portal.html#/connections",
    signedIn: true,
    ported: false,
  },
  { name: "vault", path: "/vault", proto: "portal.html#/vault", signedIn: true, ported: false },
  {
    name: "automations",
    path: "/automations",
    proto: "portal.html#/automations",
    signedIn: true,
    ported: false,
  },
  {
    name: "settings",
    path: "/settings",
    proto: "portal.html#/settings",
    signedIn: true,
    ported: false,
  },
  { name: "week", path: "/p/week", proto: "portal.html#/p/week", signedIn: true, ported: true },
  {
    // `:pickup` is the seeded pickup's id (WEEK_IDS), filled in once the family is seeded.
    name: "week-item",
    path: "/p/week?item=:pickup",
    proto: "portal.html#/p/week/thu-pick",
    signedIn: true,
    ported: true,
  },
  {
    name: "school",
    path: "/p/school/aarav",
    proto: "portal.html#/p/school/aarav",
    signedIn: true,
    ported: false,
  },
  { name: "profile", path: "/profile", proto: null, signedIn: true, ported: false },
  { name: "account", path: "/account", proto: null, signedIn: true, ported: false },
  { name: "signin", path: "/signin", proto: "portal.html#/signin", signedIn: false, ported: false },
  { name: "start", path: "/start", proto: "index.html", signedIn: false, ported: false },
  { name: "landing", path: "/", proto: null, signedIn: false, ported: false },
];

const EMAIL = "maya.visual@example.com";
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

/** The Tan family of the prototype, fictional: Maya (admin), Arjun, Aarav (14) and Ethan (5). */
async function seedFamily(): Promise<string> {
  const maya = uuidv7();
  const arjun = uuidv7();
  const aarav = uuidv7();
  const household = uuidv7();
  const token = randomBytes(32).toString("base64url");
  const phone = `+9995${Math.floor(Math.random() * 1e7)}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    for (const [id, name] of [
      [maya, "Maya Tan"],
      [arjun, "Arjun Tan"],
      [aarav, "Aarav Tan"],
    ])
      await admin.query(
        "insert into app.users (id, display_name, time_zone, status, onboarding_step) values ($1, $2, 'Asia/Singapore', 'active', null)",
        [id, name],
      );
    await admin.query("insert into app.households (id, name) values ($1, 'Tan family')", [
      household,
    ]);
    const member =
      "insert into app.household_members (id, household_id, user_id, role, display_name, colour, style, age, school_level) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)";
    await admin.query(member, [
      uuidv7(),
      household,
      maya,
      "admin",
      null,
      "sky",
      "warm",
      null,
      null,
    ]);
    await admin.query(member, [
      uuidv7(),
      household,
      arjun,
      "co_admin",
      null,
      "teal",
      "direct",
      null,
      null,
    ]);
    await admin.query(member, [
      uuidv7(),
      household,
      aarav,
      "child",
      null,
      "gold",
      "playful",
      14,
      "Sec 2",
    ]);
    await admin.query(member, [
      uuidv7(),
      household,
      null,
      "child_profile",
      "Ethan",
      "plum",
      null,
      5,
      "K2",
    ]);
    await admin.query(
      "insert into app.web_sessions (id, user_id, token_hash, expires_at) values ($1, $2, $3, now() + interval '1 day')",
      [uuidv7(), maya, createHash("sha256").update(token).digest("hex")],
    );
    await admin.query(
      "insert into app.channel_identities (id, user_id, channel, external_id, verified_at) values ($1, $2, 'whatsapp', $3, now())",
      [uuidv7(), maya, phone],
    );
    for (const toolkit of ["gmail", "googlecalendar"])
      await admin.query(
        "insert into app.connected_accounts (id, user_id, provider, provider_account_id, external_account_id, toolkit, email, scopes) values ($1, $2, 'composio', $3, $3, $4, $5, '{}')",
        [uuidv7(), maya, `fake_${toolkit}_${uuidv7()}`, toolkit, EMAIL],
      );
    await admin.query(
      "insert into app.reminders (id, user_id, text, due_at, time_zone) values ($1, $2, 'Sign the zoo trip form', now() + interval '20 minutes', 'Asia/Singapore')",
      [uuidv7(), maya],
    );
  } finally {
    await admin.end();
  }

  // A mail card waiting for a yes and an event Otie added, made by the real tool code.
  const { db, pool } = createDatabase(appUrl ?? "");
  try {
    const rec = await withSystem(db, (tx) =>
      recordInbound(tx, {
        channel: "whatsapp",
        shard: 0,
        sender: phone,
        channelMessageId: `visual-${uuidv7()}`,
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
        userId: maya,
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
        to: ["coach.tan@swim.example.com"],
        subject: "Aarav on Thursday",
        body: "Aarav will miss swim on Thursday for a school trip. Thanks, Maya",
      },
      ctx,
    );
    await callTool(
      tools,
      "calendar_add_event",
      { title: "PTM with Ms Lim", start: "2026-10-23T16:00" },
      ctx,
    );
  } finally {
    await pool.end();
  }
  await seedWeek({ maya, arjun, household });
  return token;
}

/** Ids the routes use (`:pickup` in a path), filled in by `seedWeek`. */
const WEEK_IDS: Record<string, string> = {};

/** A time in Singapore, `day` days from today there, as an ISO instant. */
const sgt = (day: number, h: number, m = 0) => {
  const local = new Date(Date.now() + 8 * 3_600_000);
  return new Date(
    Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + day, h - 8, m),
  ).toISOString();
};

/** One calendar event as the refresher stores it. */
const ev = (
  id: string,
  title: string,
  day: number,
  h: number,
  m: number,
  mins: number,
  location: string | null = null,
) => ({
  id,
  title,
  location,
  starts_at: sgt(day, h, m),
  ends_at: new Date(Date.parse(sgt(day, h, m)) + mins * 60_000).toISOString(),
  all_day: false,
});

/**
 * Family Week for the Tan family (WP5, WP1): Maya's and Arjun's shared calendars over the next
 * seven days in Singapore time, a pickup that clashes with Maya's call, Arjun asking Maya to take
 * his Saturday item (Home "Asked of you"), and a look an hour ago (the "changed" strip). Stored
 * through the same database functions the toolhost and the page use.
 */
async function seedWeek({
  maya,
  arjun,
  household,
}: {
  maya: string;
  arjun: string;
  household: string;
}) {
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    await admin.query(
      "update app.connected_accounts set sharing = 'family_items' where user_id = $1 and toolkit = 'googlecalendar'",
      [maya],
    );
    await admin.query(
      "insert into app.connected_accounts (id, user_id, provider, provider_account_id, external_account_id, toolkit, email, sharing, scopes) values ($1, $2, 'composio', $3, $3, 'googlecalendar', 'arjun.visual@example.com', 'family_items', '{}')",
      [uuidv7(), arjun, `fake_googlecalendar_${uuidv7()}`],
    );
    const store = async (user: string, account: string, events: object[]) => {
      await admin.query("select set_config('app.user_id', $1, false)", [user]);
      await admin.query(
        "select app_private.week_store_account('googlecalendar', $1, now() - interval '1 day', now() + interval '8 days', true, $2::jsonb)",
        [account, JSON.stringify(events)],
      );
      await admin.query("select set_config('app.user_id', '', false)");
    };
    await store(maya, EMAIL, [
      ev("v-swim", "Ethan's swim", 0, 17, 30, 60, "Bishan pool"),
      ev("v-form", "Sign the zoo trip form", 0, 20, 0, 15),
      ev("v-call", "Client call", 1, 15, 0, 60),
      ev("v-pick", "Ethan pickup", 1, 15, 30, 30, "Enrichment class"),
      ev("v-ptm", "PTM with Ms Lim", 3, 16, 0, 30),
      ev("v-dinner", "Family dinner", 5, 19, 0, 120, "At Nani's"),
    ]);
    await store(arjun, "arjun.visual@example.com", [
      ev("v-drop", "School drop-off", 0, 7, 30, 30, "Aarav and Ethan"),
      ev("v-swim2", "Swim", 2, 16, 0, 60, "Aarav"),
      ev("v-snacks", "Class snacks", 4, 9, 0, 30),
      ev("v-tuition", "Maths tuition", 4, 10, 0, 60, "Mr Goh"),
    ]);
    await admin.query("select app_private.week_refreshed($1)", [household]);
    const ids = await admin.query<{ external_id: string; id: string }>(
      "select external_id, id from app.week_items where household_id = $1",
      [household],
    );
    for (const r of ids.rows) WEEK_IDS[r.external_id.replace(/^v-/, "")] = r.id;
    const [mayaMember] = (
      await admin.query<{ id: string }>("select id from app.household_members where user_id = $1", [
        maya,
      ])
    ).rows;
    // Arjun asks Maya to take his Saturday tuition run: on her Home, "asked Maya" on the week.
    await admin.query("select set_config('app.user_id', $1, false)", [arjun]);
    await admin.query("select app_private.week_ask_handover($1, $2, $3, $4, $5::jsonb, null)", [
      uuidv7(),
      WEEK_IDS["tuition"],
      mayaMember?.id,
      uuidv7(),
      JSON.stringify({ text: "Arjun asks" }),
    ]);
    await admin.query("select set_config('app.user_id', '', false)");
    await admin.query(
      "insert into app.week_views (user_id, household_id, seen_at) values ($1, $2, now() - interval '1 hour') on conflict (user_id) do update set seen_at = excluded.seen_at",
      [maya, household],
    );
    WEEK_IDS["pickup"] = WEEK_IDS["pick"] ?? "";
  } finally {
    await admin.end();
  }
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".jpg": "image/jpeg",
};

/** Serves the reference copy from files (no server; the prototype's own server never runs). */
async function prototypePage(browser: Browser, w: number, h: number, viewer: string) {
  const context = await browser.newContext({
    viewport: { width: w, height: h },
    reducedMotion: "reduce",
  });
  await context.route(`${PROTO}/**`, async (route) => {
    const rel = decodeURIComponent(new URL(route.request().url()).pathname).replace(/^\/+/, "");
    const file = path.resolve(protoDir ?? "", rel || "index.html");
    if (!file.startsWith(path.resolve(protoDir ?? ""))) return route.fulfill({ status: 403 });
    try {
      const body = readFileSync(file);
      await route.fulfill({
        body,
        contentType: TYPES[path.extname(file)] ?? "application/octet-stream",
      });
    } catch {
      await route.fulfill({ status: 404, body: "not found" });
    }
  });
  await context.addInitScript((v) => {
    localStorage.setItem("otie-portal-demo-v1", JSON.stringify({ viewer: v, rm: true }));
  }, viewer);
  return context;
}

/**
 * Collects page errors, CSP messages on the console, and the page's own
 * `securitypolicyviolation` events (kept on `window.otieCsp`, read back with `cspEvents`).
 */
async function watch(page: Page) {
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(`page error: ${e.message}`));
  page.on("console", (m) => {
    if (/Content Security Policy|Refused to/i.test(m.text())) problems.push(`CSP: ${m.text()}`);
  });
  await page.addInitScript(() => {
    const w = window as typeof window & { otieCsp?: string[] };
    w.otieCsp = [];
    document.addEventListener("securitypolicyviolation", (e) => {
      w.otieCsp?.push(`${e.violatedDirective} ${e.blockedURI}`);
    });
  });
  return problems;
}

const cspEvents = (page: Page) =>
  page.evaluate(() => (window as typeof window & { otieCsp?: string[] }).otieCsp ?? []);

const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

const img = (b: Buffer) => `<img src="data:image/png;base64,${b.toString("base64")}">`;

function sheetHtml(title: string, ours: Buffer, theirs: Buffer | null, w: number): string {
  const col = Math.min(w, 720);
  return `<style>body{margin:0;padding:18px;background:#E9E7E2;font:600 15px/1.3 system-ui,sans-serif;color:#1C1917;width:max-content}
    h1{font-size:18px;margin:0 0 12px}.g{display:grid;grid-template-columns:repeat(2,${col}px);gap:16px;align-items:start}
    figure{margin:0}figcaption{margin:0 0 6px}img{display:block;width:100%;border-radius:8px;box-shadow:0 1px 3px rgba(0,0,0,.15);background:#fff}
    .none{padding:40px;border:2px dashed #B8B4AC;border-radius:8px;color:#57534E}</style>
    <h1>${title}</h1><div class="g"><figure><figcaption>Ours (next build + next start)</figcaption>${img(ours)}</figure>
    <figure><figcaption>Prototype (1c8a311, reference copy)</figcaption>${theirs ? img(theirs) : '<p class="none">The prototype has no page for this route.</p>'}</figure></div>`;
}

let token = "";
test.beforeAll(async () => {
  token = await seedFamily();
  mkdirSync(OUT, { recursive: true });
});

for (const r of ROUTES)
  for (const { w, h } of WIDTHS)
    test(`${r.name} at ${w}: no CSP violations, errors or overflow; side by side`, async ({
      browser,
      baseURL,
    }) => {
      const context = await browser.newContext({
        viewport: { width: w, height: h },
        reducedMotion: "reduce",
      });
      if (r.signedIn)
        await context.addCookies([{ name: "rift_session", value: token, url: baseURL ?? "" }]);
      const page = await context.newPage();
      const problems = await watch(page);
      await page.goto(
        r.path.replace(/:(\w+)/, (_, k: string) => WEEK_IDS[k] ?? ""),
        {
          waitUntil: "networkidle",
        },
      );
      await page.waitForTimeout(600);
      const sideways = await overflow(page);
      if (sideways > 1) problems.push(`sideways overflow: ${sideways}px`);
      problems.push(...(await cspEvents(page)).map((v) => `CSP event: ${v}`));
      const ours = await page.screenshot({ fullPage: true });
      writeFileSync(path.join(OUT, `${r.name}-${w}-ours.png`), ours);
      await context.close();

      let theirs: Buffer | null = null;
      if (r.proto && protoDir) {
        const pc = await prototypePage(browser, w, h, r.signedIn ? "maya" : "out");
        const pp = await pc.newPage();
        await pp.goto(`${PROTO}/${r.proto}`, { waitUntil: "networkidle" });
        await pp.waitForTimeout(1800); // the prototype shows Otie's line after about a second
        theirs = await pp.screenshot({ fullPage: true });
        writeFileSync(path.join(OUT, `${r.name}-${w}-prototype.png`), theirs);
        await pc.close();
      }
      const sc = await browser.newContext({ viewport: { width: 400, height: 300 } });
      const sp = await sc.newPage();
      await sp.setContent(
        sheetHtml(
          `${r.path} at ${w}${r.ported ? "" : " (not ported yet: baseline)"}`,
          ours,
          theirs,
          w,
        ),
        { waitUntil: "load" },
      );
      await sp
        .locator("body")
        .screenshot({ path: path.join(OUT, `${r.name}-${w}-sheet.jpg`), quality: 70 });
      await sc.close();

      expect(problems, "CSP violations, page errors and sideways overflow").toEqual([]);
    });

test("keyboard: skip link, focus visible, the phone menu and a drawer close with Escape", async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addCookies([{ name: "rift_session", value: token, url: baseURL ?? "" }]);
  const page = await context.newPage();
  await page.goto("/home", { waitUntil: "networkidle" }); // streamed content in place
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("#main")).toBeFocused();
  // Focus is visible: the focused nav link has an outline.
  await page.getByRole("link", { name: "Family Week" }).first().focus();
  const outline = await page.evaluate(
    () => getComputedStyle(document.activeElement as Element).outlineStyle,
  );
  expect(outline).not.toBe("none");

  // A drawer is a search param: Escape closes it and drops the param.
  await page.goto("/dev/ui?drawer=1", { waitUntil: "networkidle" });
  await expect(page.getByRole("dialog", { name: "Ethan's swim" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/dev\/ui$/);

  // Phone menu: opens as a modal, Escape closes it and focus goes back to the button.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/home", { waitUntil: "networkidle" });
  const menu = page.getByRole("button", { name: "Open the menu" });
  await menu.click();
  await expect(page.getByRole("dialog", { name: "Pages" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Pages" })).toBeHidden();
  await expect(menu).toBeFocused();
  await context.close();
});

test("reduced motion: every animation on Home finishes at once", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ reducedMotion: "reduce" });
  await context.addCookies([{ name: "rift_session", value: token, url: baseURL ?? "" }]);
  const page = await context.newPage();
  await page.goto("/home", { waitUntil: "networkidle" });
  const longest = await page.evaluate(() =>
    Math.max(
      0,
      ...document.getAnimations().map((a) => Number(a.effect?.getComputedTiming().endTime ?? 0)),
    ),
  );
  expect(longest).toBeLessThan(5);
  await context.close();
});
