import { isIP } from "node:net";
import { randomUUID } from "node:crypto";
import {
  type BrowseError,
  type BrowseResult,
  type BrowseStep,
  type Commit,
  CommitSchema,
  SNAPSHOT_CHARS,
} from "@rift/vault";
import type {
  Browser,
  BrowserContext,
  CDPSession,
  ElementHandle,
  Frame,
  Locator,
  Page,
} from "playwright";

/**
 * One browsing session for a booking (ADR-0033): a fresh Chromium driven step by step by the
 * toolhost, never by a script. The model names elements by the refs of Playwright's AI snapshot;
 * nothing it sends is evaluated in the page.
 *
 * Code, not the model, decides what commits: a `click` on a button that would book, send or pay,
 * that sends a form holding personal details, or on a page without a form once details are
 * filled in, is refused with `needs_submit`; a form that
 * still tries to send itself by navigation (a POST) is aborted. Only `submit`, which the toolhost
 * calls after the person's yes, presses such a button, and only if the page still shows exactly
 * what the card showed. Pages asking for card details are never filled or pressed (`payment`).
 */
export interface BrowseDeps {
  browser: () => Promise<Browser>;
  /** Dev and tests only: allow loopback and private addresses (a local fake site). */
  allowPrivate?: boolean;
  /** Codes only, never page text or URLs. */
  log?: (line: string) => void;
}

/** Buttons whose words say they commit something (English; anything with personal details also asks). */
const COMMIT_WORDS =
  /\b(book|booking|reserve|reservation|confirm|complete|finish|submit|send|pay|purchase|buy|checkout|check out|place order|order now|sign ?up|register|subscribe|apply|post|publish|delete|remove|cancel|request|enquire|enquiry|waitlist|wait list)\b/i;

/** Hosts a session never loads, whatever the page asks. */
const PRIVATE_SUFFIX = /(^|\.)(localhost|local|internal|intranet|home|lan|corp)$/i;

export function isPrivateAddress(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  const v = isIP(h);
  // A bare name (`intranet`) or a local suffix: never a public site.
  if (v === 0) return PRIVATE_SUFFIX.test(h) || !h.includes(".");
  if (v === 4) {
    const [a = 0, b = 0] = h.split(".").map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    );
  }
  if (v === 6)
    return (
      h === "::" ||
      h === "::1" ||
      /^f[cd]/.test(h) ||
      /^fe[89ab]/.test(h) ||
      h.startsWith("::ffff:")
    );
  return false;
}

/** Whether a URL may be loaded in a session. */
export function allowedUrl(raw: string, allowPrivate = false): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol === "data:" || url.protocol === "blob:" || url.protocol === "about:")
    return true;
  if (url.protocol !== "https:" && url.protocol !== "http:") return false;
  if (url.username || url.password) return false;
  return allowPrivate || !isPrivateAddress(url.hostname);
}

class StepError extends Error {
  constructor(
    readonly code: BrowseError,
    readonly detail?: string,
  ) {
    super(code);
  }
}

/** What the page tells us about an element, read in the page (no model input is evaluated). */
interface Probe {
  tag: string;
  kind: "link" | "button" | "field" | "select" | "other";
  label: string;
  /** Pressing it sends a form (a submit control inside a form). */
  submits: boolean;
  /** It is inside a `<form>` (many booking widgets aren't: then the whole page counts). */
  inForm: boolean;
  /**
   * Its form, or the page when it has none, holds personal details someone filled in (name,
   * email, phone, a message).
   */
  personal: boolean;
  /** A card number or security code field: the element itself, or on the page. */
  cardField: boolean;
  /** The form's filled fields, labelled, for the card. */
  entered: { label: string; value: string }[];
}

/* Runs in the page. Kept self-contained: Playwright serialises it, so its helpers live inside. */
/* oxlint-disable unicorn/consistent-function-scoping */
function probeElement(el: Element): Probe {
  const text = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
  const labelOf = (e: Element): string => {
    const aria = e.getAttribute("aria-label");
    if (aria) return text(aria);
    const by = e.getAttribute("aria-labelledby");
    if (by) {
      const t = by
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" ");
      if (text(t)) return text(t);
    }
    const labels = (e as HTMLInputElement).labels;
    const label = labels?.[0];
    if (label) {
      // A label wrapping its field: its own words, not the field's options or value.
      const copy = label.cloneNode(true) as Element;
      for (const c of Array.from(copy.querySelectorAll("input, select, textarea"))) c.remove();
      if (text(copy.textContent)) return text(copy.textContent);
    }
    if (e instanceof HTMLInputElement && (e.type === "submit" || e.type === "button"))
      return text(e.value);
    return (
      text((e as HTMLElement).innerText) ||
      text(e.getAttribute("placeholder")) ||
      text(e.getAttribute("title")) ||
      text(e.getAttribute("name"))
    );
  };
  const isCard = (e: Element) => {
    const ac = (e.getAttribute("autocomplete") ?? "").toLowerCase();
    const nm = `${e.getAttribute("name") ?? ""} ${e.id}`.toLowerCase();
    return (
      /cc-(number|csc|exp)/.test(ac) || /(card.?number|cardnumber|cvv|cvc|security.?code)/.test(nm)
    );
  };
  const control = el.closest(
    "button, a[href], input, select, textarea, [role=button], [role=link], [role=option], [role=checkbox], [role=radio]",
  );
  const e = control ?? el;
  const tag = e.tagName.toLowerCase();
  const type = (e.getAttribute("type") ?? "").toLowerCase();
  let kind: Probe["kind"] = "other";
  if (tag === "a" || e.getAttribute("role") === "link") kind = "link";
  else if (
    tag === "button" ||
    e.getAttribute("role") === "button" ||
    (tag === "input" && ["submit", "button", "image", "reset"].includes(type))
  )
    kind = "button";
  else if (tag === "select") kind = "select";
  else if (tag === "input" || tag === "textarea") kind = "field";
  const form =
    (e as HTMLButtonElement).form ?? (e.closest("form") as HTMLFormElement | null) ?? null;
  const submits =
    !!form &&
    ((tag === "button" && (type === "" || type === "submit")) ||
      (tag === "input" && (type === "submit" || type === "image")));
  const entered: { label: string; value: string }[] = [];
  let personal = false;
  const scope: ParentNode = form ?? document;
  for (const f of Array.from(scope.querySelectorAll("input, select, textarea"))) {
    const input = f as HTMLInputElement;
    const t = (input.type ?? "").toLowerCase();
    if (["hidden", "submit", "button", "image", "reset", "password", "file"].includes(t)) continue;
    let value = "";
    if (t === "checkbox" || t === "radio") {
      if (!input.checked) continue;
      value = "✓";
    } else if (f instanceof HTMLSelectElement) {
      value = text(f.selectedOptions[0]?.textContent);
    } else value = text(input.value);
    if (!value) continue;
    const ac = (f.getAttribute("autocomplete") ?? "").toLowerCase();
    const nm = `${f.getAttribute("name") ?? ""} ${f.id}`.toLowerCase();
    if (
      ["email", "tel"].includes(t) ||
      f instanceof HTMLTextAreaElement ||
      /(name|email|tel|phone|mobile|address)/.test(`${ac} ${nm}`)
    )
      personal = true;
    if (entered.length < 20) entered.push({ label: labelOf(f) || "(field)", value });
  }
  return {
    tag,
    kind,
    label: labelOf(e).slice(0, 200),
    submits,
    personal,
    cardField:
      isCard(e) ||
      document.querySelector("input[autocomplete^='cc-'], input[name*='cardnumber' i]") !== null,
    inForm: !!form,
    entered,
  };
}
/* oxlint-enable unicorn/consistent-function-scoping */

/** Pages from these hosts in a frame mean a payment form. */
const PAYMENT_FRAMES =
  /(^|\.)(stripe\.com|js\.stripe\.com|adyen\.com|braintreegateway\.com|checkout\.com|paypal\.com|2c2p\.com|omise\.co|razorpay\.com|squareup\.com|hitpay\.app)$/i;

export class BrowseSession {
  private context: BrowserContext | null = null;
  private browser: Browser | null = null;
  private page: Page | null = null;
  /** A submit was approved and is being pressed: forms may send, dialogs are accepted. */
  private armed = false;
  /** A form tried to send itself while not armed (aborted). */
  private blockedSend = false;
  private queue: Promise<unknown> = Promise.resolve();
  lastUsed = Date.now();

  constructor(
    readonly id: string,
    private readonly deps: BrowseDeps,
  ) {}

  /** One step at a time, in order. Never throws. */
  step(step: BrowseStep): Promise<BrowseResult> {
    const next = this.queue.then(() => this.run(step));
    this.queue = next.catch(() => undefined);
    return next;
  }

  async close(): Promise<void> {
    const b = this.browser;
    this.browser = this.context = this.page = null;
    await b?.close().catch(() => undefined);
  }

  private async open(): Promise<Page> {
    if (this.page && !this.page.isClosed()) return this.page;
    if (!this.browser) this.browser = await this.deps.browser();
    if (!this.context) {
      const context = await this.browser.newContext({
        serviceWorkers: "block",
        acceptDownloads: false,
        viewport: { width: 1280, height: 900 },
        locale: "en-SG",
      });
      // Every request, page or subresource: public http(s) only. A form sending itself by
      // navigation (a POST) is aborted unless an approved submit is being pressed.
      await context.route("**/*", (route) => {
        const req = route.request();
        if (!allowedUrl(req.url(), this.deps.allowPrivate)) return route.abort("blockedbyclient");
        if (req.isNavigationRequest() && req.method() !== "GET" && !this.armed) {
          this.blockedSend = true;
          return route.abort("blockedbyclient");
        }
        return route.continue();
      });
      // A popup or new tab becomes the page the session works on.
      context.on("page", (p) => this.adopt(p));
      this.context = context;
    }
    const page = await this.context.newPage();
    this.adopt(page);
    return page;
  }

  private adopt(page: Page): void {
    this.page = page;
    page.setDefaultTimeout(15_000);
    // `confirm("Book this table?")`: yes only while an approved submit is pressed.
    page.on("dialog", (d) => void (this.armed ? d.accept() : d.dismiss()).catch(() => undefined));
    page.on("download", (d) => void d.cancel().catch(() => undefined));
  }

  private async run(step: BrowseStep): Promise<BrowseResult> {
    this.lastUsed = Date.now();
    try {
      if (step.op === "open") {
        if (!allowedUrl(step.url, this.deps.allowPrivate) || !/^https?:/.test(step.url))
          throw new StepError("blocked_url");
        const page = await this.open();
        await page.goto(step.url, { waitUntil: "domcontentloaded", timeout: 30_000 });
        await this.settle(page);
        return await this.view();
      }
      const page = this.page;
      if (!page || page.isClosed()) throw new StepError("no_session", "Open a page first.");
      switch (step.op) {
        case "snapshot":
          return await this.view();
        case "back":
          await page.goBack({ waitUntil: "domcontentloaded" });
          await this.settle(page);
          return await this.view();
        case "click": {
          const el = await this.element(step.ref);
          // Only on the site the toolhost read for it (ADR-0036), as for typing.
          if (step.origin !== undefined && (await frameOrigin(el)) !== step.origin)
            throw new StepError("changed");
          const p = await el.evaluate(probeElement);
          if (this.commits(p)) {
            if (p.cardField) throw new StepError("payment");
            throw new StepError("needs_submit");
          }
          await this.press(page, el);
          if (this.blockedSend) {
            this.blockedSend = false;
            throw new StepError("needs_submit");
          }
          return await this.view();
        }
        case "type": {
          const el = await this.element(step.ref);
          // Typed text reaches the scripts of the field's own frame: only on the site the card
          // named (#41), checked on the field (an iframe from another site is that site).
          if (step.origin !== undefined && (await frameOrigin(el)) !== step.origin)
            throw new StepError("changed");
          const p = await el.evaluate(probeElement);
          if (p.kind !== "field") throw new StepError("not_possible", "That isn't a text field.");
          if (p.cardField) throw new StepError("payment");
          await el.fill(step.text);
          if (step.enter) {
            const search = await el.evaluate(
              (e) =>
                (e.getAttribute("type") ?? "").toLowerCase() === "search" ||
                e.getAttribute("role") === "searchbox" ||
                e.closest("[role=search]") !== null,
            );
            if (!search) throw new StepError("needs_submit");
            await el.press("Enter");
            await this.settle(page);
            if (this.blockedSend) {
              this.blockedSend = false;
              throw new StepError("needs_submit");
            }
          }
          return await this.view();
        }
        case "select": {
          const el = await this.element(step.ref);
          // The choice reaches the scripts of the list's own frame: only on the site the tool
          // read for it (#97), as for typing.
          if (step.origin !== undefined && (await frameOrigin(el)) !== step.origin)
            throw new StepError("changed");
          const p = await el.evaluate(probeElement);
          if (p.kind !== "select") throw new StepError("not_possible", "That isn't a list.");
          const picked = await el
            .selectOption({ label: step.option })
            .catch(() => el.selectOption(step.option))
            .catch(() => null);
          if (!picked || picked.length === 0)
            throw new StepError("not_possible", "No such option in that list.");
          await this.settle(page);
          return await this.view();
        }
        case "origin": {
          const el = await this.element(step.ref);
          const origin = await frameOrigin(el);
          // Its accessible name, only when asked: for browser auto mode's reviewer (ADR-0036 §4).
          const name = step.name ? (await el.evaluate(probeElement)).label.slice(0, 80) : "";
          // No new snapshot: that would rebuild the refs the model is about to type with (review bot on #83).
          const title = (await page.title().catch(() => "")).slice(0, 800);
          return {
            ok: true,
            url: page.url().slice(0, 2000),
            title,
            snapshot: "",
            truncated: false,
            origin,
            ...(name ? { name } : {}),
          };
        }
        case "inspect": {
          const commit = await this.commitOf(step.ref);
          return { ...(await this.view()), commit };
        }
        case "submit": {
          const now = await this.commitOf(step.ref);
          const expected = CommitSchema.parse(step.expect);
          if (JSON.stringify(now) !== JSON.stringify(expected)) throw new StepError("changed");
          if (now.payment) throw new StepError("payment");
          const el = await this.element(step.ref);
          this.armed = true;
          try {
            await this.press(page, el);
          } finally {
            this.armed = false;
            this.blockedSend = false;
          }
          return await this.view();
        }
      }
    } catch (error) {
      const code: BrowseError =
        error instanceof StepError
          ? error.code
          : error instanceof Error && error.name === "TimeoutError"
            ? "timeout"
            : "error";
      this.deps.log?.(JSON.stringify({ event: "browse_step_failed", op: step.op, error: code }));
      return {
        ok: false,
        error: code,
        ...(error instanceof StepError && error.detail ? { detail: error.detail } : {}),
      };
    }
  }

  /** A button press counts as committing when its words say so or it sends personal details. */
  private commits(p: Probe): boolean {
    if (p.kind === "link") return false;
    if (p.kind === "field" || p.kind === "select") return false;
    // A form's submit control sends its details; with no form (a script-driven widget), any
    // button on a page holding filled-in details may send them.
    return COMMIT_WORDS.test(p.label) || (p.personal && (p.submits || !p.inForm));
  }

  private async commitOf(ref: string): Promise<Commit> {
    const page = this.page;
    if (!page) throw new StepError("no_session");
    const el = await this.element(ref);
    const p = await el.evaluate(probeElement);
    if (p.kind !== "button" && p.kind !== "link" && p.kind !== "other")
      throw new StepError("not_possible", "That isn't a button.");
    const payment =
      p.cardField || page.frames().some((f) => PAYMENT_FRAMES.test(hostOf(f.url()) ?? ""));
    // The card names the site whose scripts receive the press: the button's own frame, read as
    // for typing, not the tab's address. Another site's iframe is that site (OT-062).
    const origin = await frameOrigin(el);
    if (origin === "null")
      throw new StepError(
        "not_possible",
        "That button is in a frame with no web address Otie could name on a card.",
      );
    return CommitSchema.parse({
      origin,
      label: p.label || "(unlabelled button)",
      entered: p.entered,
      payment,
    });
  }

  private async element(ref: string): Promise<Locator> {
    const page = this.page;
    if (!page) throw new StepError("no_session");
    const el = page.getByRef(ref);
    if ((await el.count().catch(() => 0)) !== 1)
      throw new StepError("stale_ref", "Take a new snapshot and use a ref from it.");
    return el;
  }

  private async press(page: Page, el: Locator): Promise<void> {
    await el.click({ timeout: 10_000 });
    await this.settle(page);
  }

  /** Lets a click's navigation or update land before the page is read. */
  private async settle(page: Page): Promise<void> {
    await page.waitForLoadState("domcontentloaded").catch(() => undefined);
    await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
  }

  private async view(): Promise<Extract<BrowseResult, { ok: true }>> {
    const page = this.page;
    if (!page || page.isClosed()) throw new StepError("no_session");
    const full = await page.ariaSnapshot({ mode: "ai", timeout: 10_000 });
    const truncated = full.length > SNAPSHOT_CHARS;
    return {
      ok: true,
      url: page.url().slice(0, 2000),
      title: (await page.title().catch(() => "")).slice(0, 800),
      snapshot: truncated ? full.slice(0, SNAPSHOT_CHARS) : full,
      truncated,
    };
  }
}

/**
 * The origin of the frame an element is in: whose scripts can read what's typed into it. Two
 * readings must agree, or it counts as `null` (no web address the card could name, so Otie won't
 * type):
 * - From the frame's URL and owner frame, as the browser records them. A srcdoc frame has its
 *   parent's origin, so walk up to that. An `about:blank` frame has its creator's, which can be
 *   another frame than its parent, so it is `null`.
 * - From `self.origin` in an isolated world the browser makes for that frame, which the page's
 *   scripts can't reach or forge. This is the frame's real security origin, so a sandboxed frame
 *   (a `sandbox` attribute or a CSP `sandbox` header) is `null` here even though its URL names the
 *   host that embeds it (review bot on #83). The frame is found by a one-off mark on its document.
 */
async function frameOrigin(el: Locator): Promise<string> {
  const handle = await el.elementHandle();
  try {
    const frame = await handle.ownerFrame();
    if (!frame) return "null";
    const byUrl = urlOrigin(frame);
    if (byUrl === "null") return "null";
    return (await realOrigin(frame, handle)) === byUrl ? byUrl : "null";
  } finally {
    await handle.dispose().catch(() => undefined);
  }
}

function urlOrigin(frame: Frame): string {
  for (let f: Frame | null = frame; f; f = f.parentFrame()) {
    const url = f.url();
    if (url.split("#")[0] === "about:srcdoc") continue; // a hash change keeps it srcdoc (review bot on #83)
    try {
      return new URL(url).origin;
    } catch {
      return "null";
    }
  }
  return "null";
}

const PROBE = "data-otie-origin-probe";

async function realOrigin(frame: Frame, handle: ElementHandle): Promise<string> {
  const mark = randomUUID();
  const page = frame.page();
  // A frame from another site runs in its own process, with its own protocol session, and so do
  // the frames nested in it: use the nearest frame up the tree that has one, else the page's
  // (review bot on #83).
  let cdp: CDPSession | null = null;
  for (let f: Frame | null = frame; f && !cdp && f.parentFrame(); f = f.parentFrame())
    cdp = await page
      .context()
      .newCDPSession(f)
      .catch(() => null);
  cdp ??= await page.context().newCDPSession(page);
  try {
    await handle.evaluate(
      (e, [name, value]) => e.ownerDocument?.documentElement.setAttribute(name, value),
      [PROBE, mark] as const,
    );
    const ids: string[] = [];
    const walk = (t: { frame: { id: string }; childFrames?: (typeof t)[] }) => {
      ids.push(t.frame.id);
      for (const c of t.childFrames ?? []) walk(c);
    };
    walk((await cdp.send("Page.getFrameTree")).frameTree);
    const found: string[] = [];
    for (const frameId of ids) {
      const world = await cdp
        .send("Page.createIsolatedWorld", { frameId, worldName: "otie-origin" })
        .catch(() => null);
      if (!world) continue;
      const r = await cdp
        .send("Runtime.evaluate", {
          contextId: world.executionContextId,
          returnByValue: true,
          expression: `[document.documentElement.getAttribute(${JSON.stringify(PROBE)}), String(self.origin)]`,
        })
        .catch(() => null);
      const [seen, origin] = (r?.result.value ?? []) as [unknown, unknown];
      if (seen === mark && typeof origin === "string") found.push(origin);
    }
    // Exactly one frame carries the mark, or nothing is trusted.
    return found.length === 1 && found[0] ? found[0] : "null";
  } finally {
    await handle
      .evaluate((e, name) => e.ownerDocument?.documentElement.removeAttribute(name), PROBE)
      .catch(() => undefined);
    await cdp.detach().catch(() => undefined);
  }
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}
