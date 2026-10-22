import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { uuidv7 } from "@rift/core";
import {
  createDatabase,
  gwOwnWaChatsSync,
  gwOwnWaIngest,
  gwOwnWaLinked,
  gwOwnWaSessions,
  ownWaChatsMine,
  ownWaRequestLink,
  ownWaSetPicked,
  recordInbound,
  tripItems,
  withSystem,
  withUser,
} from "@rift/db";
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
  /** Whose session (`SESSIONS`), for someone still signing up; Maya (done) when unset. */
  as?: string;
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
  { name: "family", path: "/family", proto: "portal.html#/family", signedIn: true, ported: true },
  {
    name: "family-invite",
    path: "/family?invite=1",
    proto: "portal.html#/family/invite",
    signedIn: true,
    ported: true,
  },
  {
    name: "family-add",
    path: "/family?add=child",
    proto: "portal.html#/family/add",
    signedIn: true,
    ported: true,
  },
  {
    name: "connections",
    path: "/connections",
    proto: "portal.html#/connections",
    signedIn: true,
    ported: true,
  },
  { name: "vault", path: "/vault", proto: "portal.html#/vault", signedIn: true, ported: true },
  {
    name: "automations",
    path: "/automations",
    proto: "portal.html#/automations",
    signedIn: true,
    ported: true,
  },
  {
    name: "automations-edit",
    path: "/automations?edit=daily-summary",
    proto: "portal.html#/automations/a4",
    signedIn: true,
    ported: true,
  },
  {
    name: "settings",
    path: "/settings",
    proto: "portal.html#/settings",
    signedIn: true,
    ported: true,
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
    // A handed-over event (ADR-0022 amendment): the "Family item" badge. "Make private" needs
    // the toolhost, which this run doesn't start, so only the badge shows here.
    name: "week-family-item",
    path: "/p/week?item=:dinner",
    proto: null,
    signedIn: true,
    ported: true,
  },
  {
    // Linked WhatsApp (ADR-0030, N9): the group picker over Maya's own seeded phone.
    name: "connections-groups",
    path: "/connections?groups=:ownlink",
    proto: "portal.html#/connections/groups",
    signedIn: true,
    ported: true,
  },
  {
    name: "school",
    path: "/p/school/aarav",
    proto: "portal.html#/p/school/aarav",
    signedIn: true,
    ported: true,
  },
  {
    // `:trip` and `:tripitem` are filled in once the trip is seeded (ADR-0029).
    name: "trip",
    path: "/p/trip/:trip",
    proto: "portal.html#/p/trip/penang",
    signedIn: true,
    ported: true,
  },
  {
    name: "trip-item",
    path: "/p/trip/:trip?item=:tripitem",
    proto: null,
    signedIn: true,
    ported: true,
  },
  { name: "profile", path: "/profile", proto: null, signedIn: true, ported: true },
  { name: "account", path: "/account", proto: null, signedIn: true, ported: true },
  {
    name: "connections-remove",
    path: "/connections/remove?account=maya.visual%40example.com",
    proto: null,
    signedIn: true,
    ported: true,
  },
  { name: "settings-leave", path: "/settings/leave", proto: null, signedIn: true, ported: true },
  {
    name: "connected",
    path: "/connected?state=ok&app=gmail",
    proto: null,
    signedIn: false,
    ported: true,
  },
  { name: "signin", path: "/signin", proto: "portal.html#/signin", signedIn: false, ported: true },
  { name: "landing", path: "/", proto: null, signedIn: false, ported: true },
  // WP9, sign-up and the ways in: one person per step (`seedSignUp`), beside the film's screens.
  { name: "start", path: "/start", proto: "index.html?step=1", signedIn: false, ported: true },
  {
    name: "start-whatsapp",
    path: "/start/whatsapp",
    proto: null,
    signedIn: true,
    as: "whatsapp",
    ported: true,
  },
  {
    name: "start-accounts",
    path: "/start/accounts",
    proto: "index.html?step=2",
    signedIn: true,
    as: "accounts",
    ported: true,
  },
  {
    // O3: the group picker over Priya's own linked phone, from the accounts step.
    name: "start-accounts-groups",
    path: "/start/accounts?groups=:priyalink",
    proto: "portal.html#/connections/groups",
    signedIn: true,
    as: "accounts",
    ported: true,
  },
  { name: "start-ai", path: "/start/ai", proto: null, signedIn: true, as: "ai", ported: true },
  {
    name: "start-profile",
    path: "/start/profile",
    proto: null,
    signedIn: true,
    as: "profile",
    ported: true,
  },
  {
    name: "start-personality",
    path: "/start/personality",
    proto: "index.html?step=3",
    signedIn: true,
    as: "personality",
    ported: true,
  },
  {
    name: "start-sharing",
    path: "/start/sharing",
    proto: null,
    signedIn: true,
    as: "sharing",
    ported: true,
  },
  {
    // Family and school logins belong to WP3 and WP7 (still on `Screen`): baselines here.
    name: "start-family",
    path: "/start/family",
    proto: "index.html?step=4",
    signedIn: true,
    as: "family",
    ported: false,
  },
  {
    name: "start-school",
    path: "/start/school",
    proto: "index.html?step=5",
    signedIn: true,
    as: "school",
    ported: false,
  },
  { name: "start-done", path: "/start/done", proto: null, signedIn: true, ported: true },
  { name: "signin-email", path: "/signin/email", proto: null, signedIn: false, ported: true },
  { name: "join", path: "/join/:invite", proto: null, signedIn: false, ported: true },
  { name: "left", path: "/left", proto: null, signedIn: false, ported: true },
];

// WP6/WP7 (School, Vault and login check): fixed ids for the seeded SLS login and its waiting
// check, so the Vault drawer and the check page have URLs (one worker runs this file).
const SLS_ITEM = uuidv7();
const SLS_CHECK = uuidv7();
ROUTES.push(
  {
    name: "vault-item",
    path: `/vault?item=${SLS_ITEM}`,
    proto: "portal.html#/vault/sls-aarav",
    signedIn: true,
    ported: true,
  },
  {
    name: "vault-check",
    path: `/vault/check/${SLS_CHECK}`,
    proto: "portal.html#/vault/check/sls-aarav",
    signedIn: true,
    ported: true,
  },
);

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
  MAYA.phone = phone;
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

/** Maya's fictional number (+999), for linking her own WhatsApp in the seed. */
const MAYA = { phone: "" };

/** A fictional WhatsApp group id for the own-WhatsApp seed. */
const jid = (n: number) => `12036300000${n}@g.us`;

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
    // Saturday's dinner was handed over to Maya earlier: a family item (ADR-0022 amendment).
    await admin.query("update app.week_items set family_item = true where id = $1", [
      WEEK_IDS["dinner"],
    ]);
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

const days = (n: number) => new Date(Date.now() + n * 864e5).toISOString();

/**
 * WP6/WP7: Aarav's School page and the Vault, as in the prototype (fictional): items filed from
 * school mail and chat (as the toolhost files them), an SLS login that waits for Maya's Singpass
 * check with its last portal read, a Google Classroom login, Maya's Parents Gateway, and some
 * activity. Everything but the English essay arrived two days ago, so only it shows as New.
 */
async function seedSchoolAndVault(session: string): Promise<void> {
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    const q = async (text: string, values: unknown[] = []) =>
      (await admin.query(text, values)).rows;
    const [me] = await q(
      `select m.id, m.user_id, m.household_id from app.web_sessions s
       join app.household_members m on m.user_id = s.user_id where s.token_hash = $1`,
      [createHash("sha256").update(session).digest("hex")],
    );
    const [aarav] = await q(
      "select id from app.household_members where household_id = $1 and role = 'child'",
      [me.household_id],
    );
    const file = async (kind: "mail" | "chat", label: string, items: object[]) => {
      const source = uuidv7();
      if (kind === "mail")
        await q(
          `insert into app.school_mail_seen (id, household_id, user_id, toolkit, account, message_id, label, status)
           values ($1::uuid, $2, $3, 'gmail', 'maya.visual@example.com', $1::text, $4, 'done')`,
          [source, me.household_id, me.user_id, label],
        );
      await q("select set_config('app.user_id', $1, false)", [me.user_id]);
      await q(
        "select app_private.school_file_items($1, $2::app.school_source_kind, $3, $4, null, $5::jsonb)",
        [aarav.id, kind, source, label, JSON.stringify(items)],
      );
      await q("select set_config('app.user_id', '', false)");
    };
    await file("mail", "Google Classroom email", [
      {
        external_id: "gc1",
        kind: "assignment",
        title: "English essay",
        subject: "Argument, 500 words",
        due_at: days(2),
        all_day: true,
        status: "due",
      },
      { external_id: "gc2", kind: "grade", title: "English oral", grade: "B+" },
      { external_id: "gc3", kind: "announcement", title: "Library books are due back on Friday" },
    ]);
    await file("mail", "School mail", [
      {
        external_id: "sm1",
        kind: "test",
        title: "Maths WA2",
        subject: "Algebra, chapters 3 to 5",
        due_at: days(6),
        all_day: true,
      },
      {
        external_id: "sm2",
        kind: "announcement",
        title: "Sports day moves to Fri 6 Nov",
        due_at: days(9),
        all_day: true,
      },
    ]);
    await file("chat", "Photo sent to Otie", [
      {
        external_id: "ph1",
        kind: "form",
        title: "Zoo trip consent",
        sign_in: "Parents Gateway",
        due_at: days(3),
        all_day: true,
      },
    ]);
    await q(
      "update app.school_items set first_seen_at = now() - interval '2 days' where child_member_id = $1 and title <> 'English essay'",
      [aarav.id],
    );
    await q(
      "insert into app.live_pages (household_id, kind, refreshed_at) values ($1, 'school', now() - interval '5 minutes') on conflict (household_id, kind) do update set refreshed_at = excluded.refreshed_at",
      [me.household_id],
    );

    // The Vault: SLS waits for Maya's Singpass check; its last read stays on the School page.
    const item =
      "insert into app.vault_items (id, household_id, member_id, platform, origin, label, username_hint, secret_envelope, added_by, use_by, check_state, last_used_at, last_read_ok_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)";
    const classroom = uuidv7();
    const gateway = uuidv7();
    await q(item, [
      SLS_ITEM,
      me.household_id,
      aarav.id,
      "mims",
      "https://sls.school.example",
      "SLS",
      "aa•••",
      '{"v":1}',
      me.user_id,
      "parents",
      "needs_check",
      days(-2),
      days(-2),
    ]);
    await q(item, [
      classroom,
      me.household_id,
      aarav.id,
      "other",
      "https://classroom.school.example",
      "Google Classroom",
      "aarav.r@school.example",
      '{"v":1}',
      me.user_id,
      "parents",
      null,
      days(-0.1),
      days(-0.1),
    ]);
    await q(item, [
      gateway,
      me.household_id,
      me.id,
      "parents_gateway",
      "https://pg.school.example",
      "Parents Gateway",
      null,
      null,
      me.user_id,
      "me",
      null,
      days(-0.2),
      days(-0.2),
    ]);
    const task = uuidv7();
    await q(
      "insert into app.browser_tasks (id, household_id, item_id, requested_by, state) values ($1, $2, $3, $4, 'waiting_check')",
      [task, me.household_id, SLS_ITEM, me.user_id],
    );
    await q(
      "insert into app.vault_checks (id, task_id, item_id, user_id, kind, state, expires_at) values ($1, $2, $3, $4, 'singpass', 'waiting', now() + interval '20 minutes')",
      [SLS_CHECK, task, SLS_ITEM, me.user_id],
    );
    for (const [label, sources] of [
      [
        "SLS",
        [
          ["Science worksheet", "assignment", "late", null, -2],
          ["Chinese composition", "assignment", "done", null, -3],
          ["Maths WA1", "grade", null, "18 / 25", null],
        ],
      ],
    ] as const)
      for (const [title, kind, status, grade, due] of sources)
        await q(
          "insert into app.school_portal_items (id, household_id, child_member_id, item_id, kind, title, status, grade, due_at, source_label, external_id, seen_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now() - interval '2 days')",
          [
            uuidv7(),
            me.household_id,
            aarav.id,
            SLS_ITEM,
            kind,
            title,
            status,
            grade,
            due === null ? null : days(due),
            label,
            title,
          ],
        );
    const log =
      "insert into app.vault_activity (id, household_id, item_id, item_label, member_id, actor_user_id, private_to, action, result, at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, now() - $10::interval)";
    for (const [id, label, member, action, result, ago, priv] of [
      [SLS_ITEM, "SLS", aarav.id, "added", "ok", "9 days", null],
      [classroom, "Google Classroom", aarav.id, "added", "ok", "9 days", null],
      [gateway, "Parents Gateway", me.id, "added", "ok", "8 days", me.user_id],
      [classroom, "Google Classroom", aarav.id, "used", "ok", "2 hours", null],
      [gateway, "Parents Gateway", me.id, "used", "ok", "5 hours", me.user_id],
      [SLS_ITEM, "SLS", aarav.id, "used", "needs_check", "2 days", null],
    ] as const)
      await q(log, [
        uuidv7(),
        me.household_id,
        id,
        label,
        member,
        me.user_id,
        priv,
        action,
        result,
        ago,
      ]);
  } finally {
    await admin.end();
  }
}

/**
 * The prototype's Penang trip (ADR-0029), filed by the real tool code as Maya: the flight from
 * her booking mail (a tainted turn, so code labels it mail), the hotel not booked yet, and the
 * days with Aarav's pick. Ids go into WEEK_IDS for the routes.
 */
async function seedTrip(session: string): Promise<void> {
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  let maya = "";
  try {
    const [me] = (
      await admin.query("select s.user_id from app.web_sessions s where s.token_hash = $1", [
        createHash("sha256").update(session).digest("hex"),
      ])
    ).rows;
    maya = me.user_id;
  } finally {
    await admin.end();
  }
  const { db, pool } = createDatabase(appUrl ?? "");
  try {
    const day = (n: number) => sgt(n, 12).slice(0, 10);
    const ctx = (tainted: boolean): ToolContext => ({
      db,
      claims: {
        userId: maya,
        turnId: uuidv7(),
        conversationId: uuidv7(),
        scope: { kind: "private" },
        tainted,
        run: { kind: "interactive" },
      },
      now: new Date(),
      timeZone: "Asia/Singapore",
      triggers: [],
      receipts: [],
      portalUrl: "http://localhost",
    });
    const tools = v1Tools();
    const made = await callTool(
      tools,
      "trip_save",
      {
        title: "Penang",
        starts: day(10),
        ends: day(12),
        summary: "Two nights by Gurney Drive, Penang Hill on Sunday, home on Monday evening.",
        budget: { amount: 2400, currency: "SGD" },
        travellers: ["everyone"],
        items: [
          {
            kind: "meal",
            title: "Gurney Drive hawker dinner",
            day: day(10),
            time: "19:00",
            status: "free",
          },
          {
            kind: "activity",
            title: "Penang Hill funicular",
            day: day(11),
            time: "09:30",
            price: 60,
            currency: "SGD",
          },
          {
            kind: "activity",
            title: "Botanic Gardens and the monkeys",
            day: day(11),
            time: "14:00",
            status: "free",
          },
          {
            kind: "activity",
            title: "Street art walk, George Town",
            day: day(11),
            time: "17:00",
            status: "free",
          },
          {
            kind: "stay",
            title: "Penang hotel, 2 rooms",
            detail: "2 nights",
            day: day(10),
            end_day: day(12),
            price: 684,
            currency: "SGD",
            cancel_by: day(3),
          },
        ],
        picks: [{ traveller: "Aarav", item: "Penang Hill funicular" }],
      },
      ctx(false),
    );
    if (!made.ok) throw new Error(`trip seed: ${made.error}`);
    const flight = await callTool(
      tools,
      "trip_save",
      {
        trip: "Penang",
        items: [
          {
            kind: "flight",
            title: "Singapore to Penang, and back",
            detail: "4 seats",
            day: day(10),
            time: "08:40",
            end_day: day(12),
            end_time: "19:10",
            status: "booked",
            reference: "K7QX2P",
            price: 828,
            currency: "SGD",
          },
        ],
      },
      ctx(true),
    );
    if (!flight.ok) throw new Error(`trip seed: ${flight.error}`);
    const link = String((made.data as { page?: string }).page ?? "");
    WEEK_IDS["trip"] = link.split("/").at(-1) ?? "";
    const items = await withUser(db, maya, (tx) => tripItems(tx, WEEK_IDS["trip"] ?? ""));
    WEEK_IDS["tripitem"] = items.find((i) => i.kind === "flight")?.id ?? "";
  } finally {
    await pool.end();
  }
}

/**
 * Linked WhatsApp (ADR-0030), through the same database functions the portal and the gateway
 * use. Maya's own phone: five groups listed, three read, one she stopped reading (saved messages
 * kept), and one with a stretch that may be missing after a pause. Her work phone (a second link,
 * labelled), and Aarav's phone, linked by Arjun, which Maya sees as the other parent. Fictional
 * groups, senders and numbers (+999). The picker route opens Maya's own phone (`:ownlink`).
 */
async function seedOwnWhatsApp(session: string): Promise<void> {
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  let maya = "";
  let arjun = "";
  let aaravMember = "";
  try {
    const [me] = (
      await admin.query("select s.user_id from app.web_sessions s where s.token_hash = $1", [
        createHash("sha256").update(session).digest("hex"),
      ])
    ).rows;
    maya = me.user_id;
    const members = (
      await admin.query(
        `select m.id, m.user_id, m.role, u.display_name from app.household_members m
         left join app.users u on u.id = m.user_id
         where m.household_id = (select household_id from app.household_members where user_id = $1)`,
        [maya],
      )
    ).rows as Array<{ id: string; user_id: string | null; role: string; display_name: string }>;
    arjun = members.find((m) => m.role === "co_admin")?.user_id ?? "";
    aaravMember = members.find((m) => m.display_name === "Aarav Tan")?.id ?? "";
  } finally {
    await admin.end();
  }
  const { db, pool } = createDatabase(appUrl ?? "");
  /** A link by `userId`, paired with a fictional account; returns its session id. */
  const linkPhone = async (
    userId: string,
    req: Parameters<typeof ownWaRequestLink>[1],
    account: string,
  ) => {
    const linkId = await withUser(db, userId, (tx) => ownWaRequestLink(tx, req));
    const sessionId =
      (await withSystem(db, (tx) => gwOwnWaSessions(tx))).find((s) => s.linkId === linkId)
        ?.sessionId ?? "";
    await withSystem(db, (tx) => gwOwnWaLinked(tx, sessionId, account));
    return { linkId, sessionId };
  };
  try {
    const { linkId, sessionId } = await linkPhone(
      maya,
      { method: "qr", whose: "mine" },
      MAYA.phone,
    );
    WEEK_IDS["ownlink"] = linkId;
    const groups = [
      ["2B parents", 31],
      ["Swim parents", 18],
      ["Mr Goh tuition", 6],
      ["Tan family", 5],
      ["Condo residents", 240],
    ] as const;
    await withSystem(db, (tx) =>
      gwOwnWaChatsSync(
        tx,
        sessionId,
        groups.map(([name, size], n) => ({ jid: jid(n), name, size })),
      ),
    );
    const chats = await withUser(db, maya, (tx) => ownWaChatsMine(tx));
    const id = (name: string) => chats.find((c) => c.name === name)?.id ?? "";
    await withUser(db, maya, (tx) =>
      ownWaSetPicked(tx, linkId, [id("2B parents"), id("Swim parents"), id("Mr Goh tuition")]),
    );
    const said: Array<[number, string, string, number]> = [
      [0, "Ms Lim", "PE kit on Friday, and the zoo form is due Monday.", 26],
      [0, "Priya", "Does anyone have the maths worksheet?", 20],
      [1, "Coach Tan", "No swim next Thursday, the pool is closed.", 30],
      [2, "Mr Goh", "Saturday's lesson moves to 10am.", 50],
    ];
    for (const [n, sender, text, hoursAgo] of said)
      await withSystem(db, (tx) =>
        gwOwnWaIngest(tx, sessionId, {
          jid: jid(n),
          waId: `visual-${uuidv7()}`,
          sender,
          fromMe: false,
          text,
          sentAt: new Date(Date.now() - hoursAgo * 3_600_000),
        }),
      );
    // She stopped reading the tuition group (kept, disconnected) and picked her family's.
    await withUser(db, maya, (tx) =>
      ownWaSetPicked(tx, linkId, [id("2B parents"), id("Swim parents"), id("Tan family")]),
    );
    // A second phone of Maya's, and Aarav's phone linked by Arjun (both parents see it).
    const extra = async (
      userId: string,
      req: Parameters<typeof ownWaRequestLink>[1],
      group: string,
      n: number,
      line: [string, string],
    ) => {
      const l = await linkPhone(userId, req, `+9996${Math.floor(Math.random() * 1e7)}`);
      await withSystem(db, (tx) =>
        gwOwnWaChatsSync(tx, l.sessionId, [{ jid: jid(n), name: group, size: 12 }]),
      );
      const [chat] = (await withUser(db, userId, (tx) => ownWaChatsMine(tx))).filter(
        (c) => c.linkId === l.linkId,
      );
      await withUser(db, userId, (tx) => ownWaSetPicked(tx, l.linkId, [chat?.id ?? ""]));
      await withSystem(db, (tx) =>
        gwOwnWaIngest(tx, l.sessionId, {
          jid: jid(n),
          waId: `visual-${uuidv7()}`,
          sender: line[0],
          fromMe: false,
          text: line[1],
          sentAt: new Date(Date.now() - 5 * 3_600_000),
        }),
      );
    };
    await extra(maya, { method: "qr", whose: "other", label: "Work phone" }, "Office carpool", 5, [
      "Wei Ling",
      "I can drive on Wednesday.",
    ]);
    await extra(
      arjun,
      { method: "qr", whose: "child", childMemberId: aaravMember },
      "Sec 2 class",
      6,
      ["Mrs Ong", "Science test moved to Monday."],
    );
    // The swim group was paused for a day: messages then may be missing.
    const gapAdmin = new pg.Client({ connectionString: adminUrl });
    await gapAdmin.connect();
    try {
      await gapAdmin.query(
        "update app.own_wa_chats set gap_from = now() - interval '3 days', gap_to = now() - interval '2 days' where id = $1",
        [id("Swim parents")],
      );
      await gapAdmin.query(
        "update app.own_wa_chats set disconnected_at = now() - interval '1 day' where id = $1",
        [id("Mr Goh tuition")],
      );
    } finally {
      await gapAdmin.end();
    }
  } finally {
    await pool.end();
  }
}

/** Sessions of people still signing up, by the step they are on (`Route.as`). */
const SESSIONS: Record<string, string> = {};

/**
 * WP9: one fictional parent per sign-up step, each in a family of their own (the Lee family's
 * second parent for the co-admin's sharing step), with what the steps before theirs left behind:
 * the verified WhatsApp number, a Gmail and Google Calendar account, a Claude plan, a style and a
 * colour. Priya (accounts) has her own WhatsApp linked with four groups, two picked (O3). Plus an
 * open invite to the Lee family for `/join/:invite`.
 */
async function seedSignUp(): Promise<void> {
  const ORDER = ["whatsapp", "accounts", "ai", "profile", "personality", "family", "school"];
  const after = (step: string, s: string) => ORDER.indexOf(step) > ORDER.indexOf(s);
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  const q = (text: string, values: unknown[] = []) => admin.query(text, values);
  let priya = "";
  try {
    const person = async (
      key: string,
      name: string,
      step: string,
      household: string,
      role: "admin" | "co_admin",
    ) => {
      const user = uuidv7();
      const session = randomBytes(32).toString("base64url");
      await q(
        "insert into app.users (id, display_name, time_zone, status, onboarding_step) values ($1, $2, 'Asia/Singapore', 'onboarding', $3)",
        [user, name, step],
      );
      const styled = step === "sharing" || after(step, "personality");
      await q(
        "insert into app.household_members (id, household_id, user_id, role, colour, style) values ($1, $2, $3, $4, $5, $6)",
        [
          uuidv7(),
          household,
          user,
          role,
          styled ? (role === "admin" ? "coral" : "teal") : null,
          styled ? "warm" : null,
        ],
      );
      await q(
        "insert into app.web_sessions (id, user_id, token_hash, expires_at) values ($1, $2, $3, now() + interval '1 day')",
        [uuidv7(), user, createHash("sha256").update(session).digest("hex")],
      );
      if (step !== "whatsapp")
        await q(
          "insert into app.channel_identities (id, user_id, channel, external_id, verified_at) values ($1, $2, 'whatsapp', $3, now())",
          [uuidv7(), user, `+9997${Math.floor(Math.random() * 1e7)}`],
        );
      const email = `${key}.visual@example.com`;
      if (step === "sharing" || after(step, "accounts") || key === "accounts")
        for (const toolkit of ["gmail", "googlecalendar"])
          await q(
            "insert into app.connected_accounts (id, user_id, provider, provider_account_id, external_account_id, toolkit, email, scopes) values ($1, $2, 'composio', $3, $3, $4, $5, '{}')",
            [uuidv7(), user, `fake_${toolkit}_${uuidv7()}`, toolkit, email],
          );
      if (step === "sharing" || after(step, "ai"))
        await q(
          "insert into app.ai_plans (id, owner_user_id, household_id, provider, plan_type, status) values ($1, $2, $3, 'claude', 'max', 'connected')",
          [uuidv7(), user, household],
        );
      SESSIONS[key] = session;
      return user;
    };
    const family = async (name: string) => {
      const id = uuidv7();
      await q("insert into app.households (id, name) values ($1, $2)", [id, name]);
      return id;
    };
    for (const step of ORDER) {
      const household = await family(`${step} family`);
      const user = await person(step, "Priya Lee", step, household, "admin");
      if (step === "accounts") priya = user;
      if (step === "family" || step === "school")
        await q(
          "insert into app.household_members (id, household_id, user_id, role, display_name, colour, age, school_level) values ($1, $2, null, 'child_profile', 'Mei', 'plum', 7, 'P1')",
          [uuidv7(), household],
        );
    }
    // The Lee family: Priya (done) and Wei, the second parent, at "what the family sees".
    const lee = await family("The Lees");
    const priyaDone = uuidv7();
    await q(
      "insert into app.users (id, display_name, time_zone, status, onboarding_step) values ($1, 'Priya Lee', 'Asia/Singapore', 'active', null)",
      [priyaDone],
    );
    await q(
      "insert into app.household_members (id, household_id, user_id, role, colour, style) values ($1, $2, $3, 'admin', 'coral', 'warm')",
      [uuidv7(), lee, priyaDone],
    );
    await person("sharing", "Wei Lee", "sharing", lee, "co_admin");
    const invite = randomBytes(32).toString("base64url");
    await q(
      "insert into app.household_invites (id, household_id, token_hash, role, invitee_name, invited_by, expires_at) values ($1, $2, $3, 'child', 'Mei', $4, now() + interval '7 days')",
      [uuidv7(), lee, createHash("sha256").update(invite).digest("hex"), priyaDone],
    );
    WEEK_IDS["invite"] = invite;
  } finally {
    await admin.end();
  }

  // O3: Priya links her own WhatsApp on the accounts step, through the portal's functions.
  const { db, pool } = createDatabase(appUrl ?? "");
  try {
    const linkId = await withUser(db, priya, (tx) =>
      ownWaRequestLink(tx, { method: "qr", whose: "mine" }),
    );
    const sessionId =
      (await withSystem(db, (tx) => gwOwnWaSessions(tx))).find((s) => s.linkId === linkId)
        ?.sessionId ?? "";
    await withSystem(db, (tx) =>
      gwOwnWaLinked(tx, sessionId, `+9998${Math.floor(Math.random() * 1e7)}`),
    );
    await withSystem(db, (tx) =>
      gwOwnWaChatsSync(tx, sessionId, [
        { jid: jid(7), name: "P1 parents", size: 28 },
        { jid: jid(8), name: "Ballet mums", size: 12 },
        { jid: jid(9), name: "Lee family", size: 6 },
        { jid: "120363000000010@g.us", name: "Block 12 residents", size: 180 },
      ]),
    );
    const chats = await withUser(db, priya, (tx) => ownWaChatsMine(tx));
    await withUser(db, priya, (tx) =>
      ownWaSetPicked(
        tx,
        linkId,
        chats.filter((c) => c.name === "P1 parents" || c.name === "Lee family").map((c) => c.id),
      ),
    );
    WEEK_IDS["priyalink"] = linkId;
  } finally {
    await pool.end();
  }
}

let token = "";
test.beforeAll(async () => {
  // Seeding every family and each sign-up step takes a while on a busy machine.
  test.setTimeout(240_000);
  token = await seedFamily();
  await seedSchoolAndVault(token);
  await seedTrip(token);
  await seedOwnWhatsApp(token);
  await seedSignUp();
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
        await context.addCookies([
          {
            name: "rift_session",
            value: r.as ? (SESSIONS[r.as] ?? "") : token,
            url: baseURL ?? "",
          },
        ]);
      const page = await context.newPage();
      const problems = await watch(page);
      await page.goto(
        r.path.replace(/:(\w+)/g, (_, k: string) => WEEK_IDS[k] ?? ""),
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
