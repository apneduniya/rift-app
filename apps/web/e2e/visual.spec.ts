import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { adminUrl, appUrl, ROUTES, routeUrl, seedAll, SESSIONS } from "./visual-seed";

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
const protoDir = process.env["PROTOTYPE_DIR"];
const OUT = process.env["VISUAL_OUT"] ?? "/tmp/otie-visual";
test.skip(!adminUrl || !appUrl, "needs RIFT_E2E_DATABASE_URL and RIFT_E2E_APP_DATABASE_URL");

const PROTO = "http://otie-prototype.test";
const WIDTHS = [
  { w: 1440, h: 900 },
  { w: 820, h: 1180 },
  { w: 390, h: 844 },
] as const;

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
  // Seeding every family and each sign-up step takes a while on a busy machine.
  test.setTimeout(240_000);
  token = await seedAll();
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
      await page.goto(routeUrl(r.path), { waitUntil: "networkidle" });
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

// The sign-up steps block on the server (`instant = false`) instead of a page-wide <Loading />:
// that skeleton stayed up for React's ~300 ms minimum on every step, then the page jumped in.
for (const r of ROUTES.filter((x) => x.path.startsWith("/start/")))
  test(`${r.name}: the step comes as one page, no loading skeleton first`, async ({ request }) => {
    const res = await request.get(routeUrl(r.path), {
      headers: { cookie: `rift_session=${r.as ? (SESSIONS[r.as] ?? "") : token}` },
      maxRedirects: 0,
    });
    const html = await res.text();
    expect(res.status(), "the person's own step, not a redirect").toBe(200);
    expect(/<h1[\s>]/.test(html), "the step's title is in the HTML").toBe(true);
    expect(
      html.includes('aria-busy="true" aria-live="polite"'),
      "no page-wide loading skeleton",
    ).toBe(false);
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

// The signed-in pages block on the server (`instant = false`) instead of a page-wide skeleton,
// which stayed up for React's ~300 ms minimum with no header or tab bar on every tap and load.
// Each page's skeleton was a busy box whose first child is a hidden "Loading…"-style label.
const SKELETON = /aria-busy="true"[^>]*><span class="sr-only">[^<]*…<\/span>/;
for (const r of ROUTES.filter((x) => x.signedIn && !x.path.startsWith("/start/")))
  test(`${r.name}: the page comes as one, no loading skeleton first`, async ({ request }) => {
    const res = await request.get(routeUrl(r.path), {
      headers: { cookie: `rift_session=${r.as ? (SESSIONS[r.as] ?? "") : token}` },
      maxRedirects: 0,
    });
    expect(res.status(), "served, not an error").toBeLessThan(400);
    expect(SKELETON.test(await res.text()), "no page-wide loading skeleton").toBe(false);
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

test("the way in paints itself, not a skeleton: /start's prerendered shell holds Otie and the title", async ({
  request,
}) => {
  // Everything before React's first streamed segment is the static shell. Behind a page-wide
  // <Loading /> that was the skeleton, and on phones it showed for React's ~300 ms reveal
  // throttle before the whole page jumped in under it. Only the ways in may stream.
  const html = await (await request.get("/start")).text();
  const streamed = html.indexOf('<div hidden id="S:');
  const shell = streamed >= 0 ? html.slice(0, streamed) : html;
  expect(/<h1[\s>]/.test(shell), "the title is in the shell").toBe(true);
  expect(/<img[^>]*otie-rise/.test(shell), "Otie is in the shell").toBe(true);
  expect(shell.includes("animate-pulse"), "no loading skeleton in the shell").toBe(false);
});
