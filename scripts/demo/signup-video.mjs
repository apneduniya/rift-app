// Records Otie's sign-up end to end on a deployed portal: the portal on the left, the WhatsApp
// simulator in phone view on the right, ending with Otie's first reply. Output: one MP4.
//
//   OTIE_PORTAL=https://otie-portal.vercel.app OTIE_NAME=Asha OTIE_EMAIL=asha@example.com \
//   OTIE_CODE_CMD='…prints the newest sign-in code…' node scripts/demo/signup-video.mjs
//
// - The simulator must answer on OTIE_SIM (default http://localhost:4800): an SSM port forward to
//   staging (deploy/staging/README.md, "Simulator instead") with staging on the simulator.
// - OTIE_CODE_CMD is a shell command that prints the 6-digit code from the newest Otie email newer
//   than $SINCE (ms since epoch). The script never prints the code.
// - OTIE_APPS (default gmail) is the accounts to add, comma-separated portal ids: gmail,
//   google-calendar. Each is a consent page of its own.
// - Google's consent (connecting each app) and Claude's sign-in need a person. Both open in your
//   everyday browser (`open`); Google refuses automated browsers. The script prints "WAIT:" and
//   waits up to 15 minutes at each. For Claude, copying its code is enough (macOS clipboard).
// - COMPOSIO_API_KEY (the portal's) lets it see when each app is connected.
// - Needs ffmpeg. OTIE_OUT (default /tmp/otie-video) holds the parts and otie-signup.mp4.
import { execFileSync } from "node:child_process";
import { beat, chromium, emailCode, env, join, log, phoneUrl, prepare, recording } from "./lib.mjs";

const PORTAL = env("OTIE_PORTAL").replace(/\/$/, "");
const SIM = env("OTIE_SIM", "http://localhost:4800").replace(/\/$/, "");
const NAME = env("OTIE_NAME");
const EMAIL = env("OTIE_EMAIL");
const CODE_CMD = env("OTIE_CODE_CMD");
const OUT = env("OTIE_OUT", "/tmp/otie-video");
const FIRST = env("OTIE_FIRST_MESSAGE", "What's on this week?");
const APPS = env("OTIE_APPS", "gmail").split(",");
const WAIT_MS = 15 * 60_000;
// Portal app id → its label on the accounts step and its Composio toolkit.
const APP = {
  gmail: { label: "Gmail", toolkit: "gmail" },
  "google-calendar": { label: "Google Calendar", toolkit: "googlecalendar" },
};

const closeTabs = (p) => void p.close().catch(() => {});
const clip = () => execFileSync("pbpaste", { encoding: "utf8" }).trim();

/** Waits until Composio has an active connection of `toolkit` made after `since`. */
async function connectionActive(toolkit, since) {
  const key = env("COMPOSIO_API_KEY");
  const until = Date.now() + WAIT_MS;
  while (Date.now() < until) {
    try {
      const r = await fetch(
        `https://backend.composio.dev/api/v3/connected_accounts?toolkit_slugs=${toolkit}&statuses=ACTIVE&limit=10&order_by=created_at`,
        { headers: { "x-api-key": key }, signal: AbortSignal.timeout(10_000) },
      );
      const items = (await r.json()).items ?? [];
      if (items.some((a) => Date.parse(a.created_at) >= since - 60_000)) return;
    } catch (error) {
      log(`composio: ${error instanceof Error ? error.name : "error"}; trying again`);
    }
    await beat(4000);
  }
  throw new Error(`${toolkit} wasn't connected within 15 minutes`);
}

prepare(OUT);

const browser = await chromium.launch({ headless: false, slowMo: 120 });
const portalCtx = await recording(browser, OUT, "portal", { width: 1280, height: 860 });
const portal = await portalCtx.newPage();
const t0 = Date.now();
// The phone opens at the WhatsApp step, where the portal names its person. Until then the right
// side is a plain stage, padded in when the two recordings are joined.
let phoneCtx;
let phone;
let phoneAt = 0;

try {
  // 1 · Sign in with an emailed code.
  log("portal: start");
  await portal.goto(`${PORTAL}/start`);
  await beat(1800);
  await portal.getByRole("link", { name: "Continue with email" }).click();
  // Click first: a streamed form arrives hidden before it is moved into place, and typing into
  // it then goes nowhere; a click waits until the field is visible.
  await portal.locator("#name").click();
  await portal.locator("#name").pressSequentially(NAME, { delay: 70 });
  await portal.locator("#email").click();
  await portal.locator("#email").pressSequentially(EMAIL, { delay: 45 });
  const since = Date.now() - 5000;
  await portal.getByRole("button", { name: "Send me a code" }).click();
  log("portal: code sent; reading the mailbox");
  const code = await emailCode(CODE_CMD, since);
  await portal.locator("#code").click();
  await portal.locator("#code").pressSequentially(code, { delay: 140 });
  await beat();
  await portal
    .getByRole("button", { name: /Verify|Continue|Sign in/ })
    .first()
    .click();

  // 2 · WhatsApp: send the link message from the phone.
  await portal.getByRole("heading", { name: "Send Otie one message" }).waitFor({ timeout: 30_000 });
  log("portal: WhatsApp step");
  const open = portal.getByRole("link", { name: /Open WhatsApp/ }).first();
  await portal.waitForFunction(
    (a) => a && a.getAttribute("href") !== "#",
    await open.elementHandle(),
    { timeout: 30_000 },
  );
  await beat(1500);
  const href = await open.getAttribute("href");
  if (!href) throw new Error("no WhatsApp link on the page");
  phoneAt = Date.now() - t0;
  phoneCtx = await recording(browser, OUT, "phone", { width: 500, height: 860 });
  phone = await phoneCtx.newPage();
  await phone.goto(phoneUrl(SIM, href));
  await phone.getByTitle("Send").waitFor({ timeout: 30_000 });
  await beat(1200);
  await phone.getByTitle("Send").click();
  log("phone: link message sent");

  // 3 · Accounts: connect each app. Google won't sign in inside an automated browser, so its
  // consent page opens in your everyday browser; the portal here then finishes the connection.
  await portal
    .getByRole("heading", { name: /Connect your mail and calendars/ })
    .waitFor({ timeout: 90_000 });
  await beat(1500);
  for (const [i, id] of APPS.entries()) {
    const app = APP[id];
    if (!app) throw new Error(`OTIE_APPS: no app ${id}`);
    const add = portal.getByRole("link", { name: `Add ${app.label}` });
    await add.scrollIntoViewIfNeeded();
    await add.hover();
    await beat(800);
    const started = Date.now();
    // The portal's own connect request, in this browser's session: it sets the pending-connection
    // cookie and answers with Composio's sign-in link.
    const connect = await portalCtx.request.get(
      `${PORTAL}/api/apps/connect?app=${id}${i > 0 ? "&another=1" : ""}`,
      { maxRedirects: 0 },
    );
    const consent = connect.headers()["location"];
    if (!consent || !consent.startsWith("https:")) {
      throw new Error(`the portal gave no sign-in link for ${app.label}`);
    }
    execFileSync("open", [consent]);
    log(
      `WAIT: Google's consent page for ${app.label} is open in your browser: sign in and allow access (up to 15 min)`,
    );
    await connectionActive(app.toolkit, started);
    await portal.goto(`${PORTAL}/api/apps/callback`);
    // The callback lands back on this step; "?error=" there means this app didn't connect.
    if (new URL(portal.url()).searchParams.has("error")) {
      throw new Error(`${app.label} didn't connect (${new URL(portal.url()).search})`);
    }
    await portal.getByText("Connected").first().waitFor({ timeout: 60_000 });
    log(`portal: ${app.label} connected`);
    await beat(2000);
  }
  await portal.getByRole("button", { name: "Continue" }).click();

  // 4 · AI plan: Claude's sign-in opens in your everyday browser; paste its code into the portal
  // window, as anyone signing up does.
  await portal.getByRole("heading", { name: "Bring your AI plan" }).waitFor({ timeout: 30_000 });
  await beat(1200);
  const claude = portal.getByRole("region", { name: /Anthropic/ });
  // The portal opens Claude's page in a tab of this browser; Claude won't sign in here either, so
  // close that tab and take the link from the portal's own "Open it again". A new family's box
  // starts on this first click; if it isn't ready in time the portal offers "Try again", which is
  // what a person would press.
  portalCtx.on("page", closeTabs);
  let claudeUrl = "";
  for (let attempt = 1; !claudeUrl; attempt++) {
    await claude.getByRole("button", { name: /^(Connect|Try again with) Claude$/ }).click();
    const again = claude.getByRole("link", { name: "Open it again" });
    const retry = claude.getByRole("button", { name: "Try again with Claude" });
    await again.or(retry).first().waitFor({ timeout: 150_000 });
    if (await again.isVisible()) {
      claudeUrl = (await again.getAttribute("href")) ?? "";
    } else {
      if (attempt >= 3) throw new Error("Claude's sign-in didn't start after 3 tries");
      log(`portal: Claude sign-in didn't start (attempt ${attempt}); trying again`);
      await beat(5000);
    }
  }
  portalCtx.off("page", closeTabs);
  await portal.bringToFront();
  const clipBefore = clip();
  execFileSync("open", [claudeUrl]);
  log(
    "WAIT: Claude is open in your browser: Authorize, then copy the code (the script pastes it) (up to 15 min)",
  );
  // Copying Claude's code is enough: it goes from the clipboard straight into the portal, never
  // printed. Pasting it into the portal window by hand works too.
  const connected = claude.getByText(/Connected/);
  for (const until = Date.now() + WAIT_MS; !(await connected.isVisible());) {
    if (Date.now() > until) throw new Error("Claude wasn't connected within 15 minutes");
    const now = clip();
    if (now !== clipBefore && /^[\w-]{20,}#[\w-]{10,}$/.test(now)) {
      await portal.getByPlaceholder("Paste the code from Claude").fill(now);
      await portal.getByRole("button", { name: "Send code to Claude" }).click();
      await connected.waitFor({ timeout: 120_000 });
      break;
    }
    await beat(1000);
  }
  log("portal: Claude connected");
  await beat(1200);
  await portal.getByText("Share with my family").click();
  await portal.getByRole("button", { name: "Continue" }).click();

  // 5 · What Otie learned: carry on (the scan may still be running).
  await portal
    .getByRole("heading", { name: "Here is what I learned" })
    .waitFor({ timeout: 30_000 });
  await beat(2500);
  await portal
    .getByRole("button", { name: /Carry on, I.ll look later|Skip for now|Continue/ })
    .first()
    .click();

  // 6 · How Otie talks.
  await portal
    .getByRole("heading", { name: "How should I talk to you?" })
    .waitFor({ timeout: 30_000 });
  await beat(1200);
  await portal.getByLabel(/Warm/).check();
  await beat(700);
  await portal.getByRole("radio", { name: "Coral" }).check();
  await beat(1200);
  await portal.getByRole("button", { name: "Continue" }).click();

  // 7 · Family, then 8 · school logins, then done.
  await portal.getByRole("heading", { name: "Bring in your family" }).waitFor({ timeout: 30_000 });
  await beat(1500);
  const family = portal.getByLabel(/family.s name/);
  if ((await family.count()) > 0 && !(await family.inputValue())) {
    await family.click();
    await family.pressSequentially(`${NAME}'s family`, { delay: 60 });
  }
  await portal.getByRole("button", { name: "Continue" }).click();
  await portal.getByRole("heading", { name: /school logins/ }).waitFor({ timeout: 30_000 });
  await beat(1500);
  await portal.getByRole("button", { name: "Continue" }).click();
  await portal.getByRole("heading", { name: /You.re all set/ }).waitFor({ timeout: 30_000 });
  log("portal: sign-up done");
  await beat(2500);

  // The first real message, and Otie's reply.
  await phone.bringToFront();
  const box = phone.getByPlaceholder("Message");
  await box.click();
  await box.pressSequentially(FIRST, { delay: 70 });
  const before = await phone.locator(".row.theirs").count();
  await phone.getByTitle("Send").click();
  log("phone: first message sent; waiting for Otie (its box may be starting)");
  await phone
    .locator(".row.theirs")
    .nth(before)
    .waitFor({ timeout: 5 * 60_000 });
  await beat(6000);
  log("phone: Otie replied");
} finally {
  await portalCtx.close();
  await phoneCtx?.close();
  await browser.close();
}

if (!phone) throw new Error("the phone never opened");
log(`video: ${await join(OUT, portal, phone, phoneAt, "otie-signup.mp4")}`);
