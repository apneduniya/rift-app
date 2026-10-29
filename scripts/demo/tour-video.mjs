// Records a tour of Otie for a family that has already signed up: real messages to Otie on the
// simulator phone (right) for the everyday jobs in the PRD, and each portal page where the result
// shows up (left). Output: one MP4. Every scene is tried on its own; one that fails is logged
// ("scene failed") and the tour carries on, so the video doubles as a test run.
//
//   OTIE_PORTAL=https://otie-portal.vercel.app OTIE_EMAIL=asha@example.com OTIE_SIM_AS="Asha 1a2b" \
//   OTIE_TEACHER=teacher@example.com OTIE_CODE_CMD='…' node scripts/demo/tour-video.mjs
//
// - Signs in with an emailed code (OTIE_CODE_CMD, as in signup-video.mjs); no Google or Claude
//   sign-in is needed, the family's accounts are already connected.
// - OTIE_SIM_AS is this person in the simulator: the portal names them "<first name> <last 4 of
//   their user id>" ("Person …" without a name).
// - OTIE_TEACHER gets the email Otie drafts (as the swim coach); the tour approves it, so it is
//   really sent. Use an address you own.
// - Needs ffmpeg and the simulator on OTIE_SIM (default http://localhost:4800).
import {
  beat,
  chromium,
  emailCode,
  env,
  join,
  log,
  phoneUrl,
  prepare,
  recording,
  typeInto,
} from "./lib.mjs";
import path from "node:path";

const PORTAL = env("OTIE_PORTAL").replace(/\/$/, "");
const SIM = env("OTIE_SIM", "http://localhost:4800").replace(/\/$/, "");
const EMAIL = env("OTIE_EMAIL");
const AS = env("OTIE_SIM_AS");
const COACH = env("OTIE_TEACHER");
const CODE_CMD = env("OTIE_CODE_CMD");
const OUT = env("OTIE_OUT", "/tmp/otie-tour");
const REPLY_MS = 4 * 60_000;

prepare(OUT);
const browser = await chromium.launch({ headless: false, slowMo: 100 });

// A made-up school circular to forward, drawn here (fictional school, no real data).
const circular = path.join(OUT, "sports-day-circular.png");
{
  const page = await browser.newPage({ viewport: { width: 620, height: 760 } });
  await page.setContent(`<body style="margin:0;font:16px Georgia,serif;background:#fffdf7;color:#222">
    <div style="padding:36px 40px">
      <div style="font:600 13px Arial;letter-spacing:.12em;color:#7a5c2e">MAPLE GROVE PRIMARY SCHOOL</div>
      <h1 style="font-size:30px;margin:14px 0 6px">Sports Day 2026</h1>
      <div style="color:#666;margin-bottom:22px">Circular 41 · To parents of Primary 3</div>
      <p>Dear parents,</p>
      <p>Our annual <b>Sports Day</b> is on <b>Friday 13 November, 8:30 am to 12:30 pm</b>, at the school field.</p>
      <ul><li>Children wear their <b>house colour T-shirt</b> and bring a water bottle.</li>
      <li>Parents are welcome from <b>10:00 am</b> for the family relay.</li>
      <li>Please return the consent slip by <b>Monday 9 November</b>.</li></ul>
      <p>Thank you,<br>Ms. R. Tan, Year Head</p>
    </div></body>`);
  await page.screenshot({ path: circular });
  await page.close();
}

const portalCtx = await recording(browser, OUT, "portal", { width: 1280, height: 860 });
const phoneCtx = await recording(browser, OUT, "phone", { width: 500, height: 860 });
const portal = await portalCtx.newPage();
const phone = await phoneCtx.newPage();
const failed = [];
// A page's video starts at its first load, so the phone's starts later than the portal's.
let phoneAt = 0;

/** One scene; a failure is logged and the tour goes on. */
async function scene(name, run) {
  log(`scene: ${name}`);
  try {
    await run();
  } catch (error) {
    failed.push(name);
    log(`scene failed: ${name}: ${String(error).split("\n")[0]}`);
  }
}

/** Otie's messages in the open chat, as text. */
const otieTexts = () => phone.locator(".row.theirs .text").allInnerTexts();

/** Sends `text` (and an optional file) to Otie and waits until Otie has replied and gone quiet. */
async function ask(text, file) {
  const before = await phone.locator(".row.theirs").count();
  await typeInto(phone.getByPlaceholder("Message"), text, 32);
  await beat(500);
  if (file) await phone.locator('input[type="file"]').setInputFiles(file);
  else await phone.getByTitle("Send").click();
  await phone.locator(".row.theirs").nth(before).waitFor({ timeout: REPLY_MS });
  // Otie may send more than one message: wait for 6 s without a new one or "typing…".
  for (let quiet = 0, last = -1; quiet < 6;) {
    const n = await phone.locator(".row.theirs").count();
    const typing = await phone.locator(".head-sub.typing-text").count();
    quiet = n === last && typing === 0 ? quiet + 1 : 0;
    last = n;
    await beat(1000);
  }
  const all = await otieTexts();
  log(`otie: ${(all.at(-1) ?? "").replace(/\s+/g, " ").slice(0, 160)}`);
}

/**
 * Opens a page from the sidebar (or by path), waits until it has loaded (its address and heading,
 * not the loading skeleton), then scrolls through it slowly.
 */
async function visit(label, href = "/home") {
  const prefix = href.startsWith("^") ? href.slice(1) : href;
  const nav = portal.getByRole("navigation", { name: "Pages" });
  const link = href.startsWith("^")
    ? nav.locator(`a[href^="${prefix}"]`).first()
    : nav.getByRole("link", { name: label, exact: true });
  if (await link.count()) await link.click();
  else await portal.goto(`${PORTAL}${prefix}`, { timeout: 60_000 });
  await portal.waitForURL((u) => u.pathname.startsWith(prefix), { timeout: 60_000 });
  await portal.locator("main h1").first().waitFor({ timeout: 60_000 });
  await portal.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
  await beat(2500);
  const height = await portal.evaluate(() => document.documentElement.scrollHeight - innerHeight);
  for (let y = 0; y < height; y += 220) {
    await portal.mouse.wheel(0, 220);
    await beat(600);
  }
  if (height > 0) {
    await beat(1200);
    await portal.evaluate(() => scrollTo({ top: 0, behavior: "smooth" }));
  }
  await beat(1500);
}

const t0 = Date.now();
try {
  await scene("sign in with an emailed code", async () => {
    // Twice at most: a code that arrives late or is refused gets one fresh try.
    for (let attempt = 1; ; attempt++) {
      await portal.goto(`${PORTAL}/signin/email`);
      await beat(1500);
      await typeInto(portal.locator("#email"), EMAIL, 40);
      const since = Date.now() - 5000;
      await portal.getByRole("button", { name: "Send me a code" }).click();
      const code = await emailCode(CODE_CMD, since);
      await typeInto(portal.locator("#code"), code, 120);
      await portal.getByRole("button", { name: "Continue" }).first().click();
      try {
        await portal.waitForURL(/\/home/, { timeout: 60_000 });
        break;
      } catch (error) {
        const said = await portal.locator("#code-error, #email-error").allInnerTexts();
        log(
          `sign-in attempt ${attempt} didn't reach Home: ${said.join(" ").trim() || "no message"}`,
        );
        if (attempt >= 2) throw error;
      }
    }
    await beat(2500);
  });

  await scene("open the chat with Otie", async () => {
    phoneAt = Date.now() - t0;
    await phone.goto(phoneUrl(SIM, `/?as=${encodeURIComponent(AS)}`));
    await phone.getByText("Otie", { exact: true }).first().click();
    await phone.getByPlaceholder("Message").waitFor();
    await beat(1500);
  });

  await scene("home", () => visit("Home", "/home"));

  await scene("reminder", () => ask("Remind me Sunday at 8pm to pay the maid"));
  await scene("shopping list", () => ask("Add milk, eggs and bread to our shopping list"));
  await scene("remember", () =>
    ask("Remember: Aarav's swim class is every Saturday at 9am at Bukit Timah pool"),
  );
  await scene("forwarded school circular", () =>
    ask("From Aarav's school. Can you put this on our week?", circular),
  );
  // Something on this week's calendar (two days out), so Family Week has it.
  const soon = new Date(Date.now() + 2 * 86_400_000).toLocaleDateString("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
  await scene("calendar event this week", async () => {
    await ask(`Put Aarav's dentist appointment on our calendar for ${soon} at 4pm`);
    // Refresh asks the worker to read the calendars again (within a minute); Family Week comes
    // back to it after the trip.
    await visit("Family Week", "/p/week");
    await portal.getByRole("button", { name: "Refresh" }).click();
    await beat(2500);
  });

  await scene("trip", () =>
    ask("We're going to Penang 12 to 15 December with the kids. Start a trip page for it"),
  );
  await scene("Trip page", async () => {
    await portal.reload();
    await visit("Trip", "^/p/trip/");
  });
  await scene("Family Week", async () => {
    // Until the calendars have been read again, reload (up to a minute).
    for (let i = 0; i < 4; i++) {
      await portal.goto(`${PORTAL}/p/week`, { timeout: 60_000 });
      await portal.locator("main h1").first().waitFor({ timeout: 60_000 });
      if (await portal.getByText(/dentist/i).count()) break;
      await beat(15_000);
    }
    await visit("Family Week", "/p/week");
  });

  // A new request every run (a day 2 to 6 weeks out): Otie remembers mail it already sent and
  // says so instead of asking again.
  const missed = new Date(Date.now() + (14 + Math.floor(Math.random() * 28)) * 86_400_000);
  const day = missed.toLocaleDateString("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
  await scene("email draft that needs a yes", () =>
    ask(`Email Aarav's swim coach at ${COACH} that he'll miss swim practice on ${day}`),
  );
  await scene("Approvals: say yes", async () => {
    await visit("Approvals", "/approvals");
    const yes = portal.getByRole("button", { name: /^(Yes|Send|Approve)/ }).first();
    await yes.waitFor({ timeout: 30_000 });
    await yes.scrollIntoViewIfNeeded();
    await beat(1500);
    await yes.click();
    // Once the mail has gone, the card leaves Waiting for History.
    await portal.getByText("Nothing is waiting for your yes.").waitFor({ timeout: 60_000 });
    await beat(3000);
  });

  await scene("what Otie knows", () => ask("What do you know about Aarav?"));

  for (const [label, href] of [
    ["Automations", "/automations"],
    ["Connections", "/connections"],
    ["Vault", "/vault"],
    ["Family and access", "/family"],
    ["Settings", "/settings"],
    ["Home", "/home"],
  ]) {
    await scene(label, () => visit(label, href));
  }
} finally {
  await portalCtx.close();
  await phoneCtx.close();
  await browser.close();
}

const video = await join(OUT, portal, phone, phoneAt, "otie-tour.mp4");
log(`video: ${video} (${Math.round((Date.now() - t0) / 1000)} s)`);
log(failed.length ? `scenes failed: ${failed.join("; ")}` : "every scene ran");
