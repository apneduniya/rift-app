import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { BrowseResult, BrowseStep } from "@rift/vault";
import { chromium } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { allowedUrl, BrowseSession, isPrivateAddress } from "./browse.js";
import { createRunnerServer } from "./server.js";

/**
 * Browsing for bookings (ADR-0033) against a fake restaurant site with real headless Chromium.
 * The site counts what reached it, so each test can check that nothing was booked without a
 * submit. Needs Playwright's Chromium (see runner.test.ts).
 */
const bookings: Record<string, string>[] = [];
const posts: string[] = [];

const page = (title: string, body: string) =>
  `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`;

const PAGES: Record<string, string> = {
  "/": page(
    "Fake Bistro",
    `<h1>Fake Bistro</h1>
     <form role="search" action="/search"><input type="search" name="q" aria-label="Search venues"></form>
     <a href="/book">Book a table</a> <a href="/pay">Deposit</a> <a href="/sneaky">Times</a>`,
  ),
  "/book": page(
    "Book",
    `<h1>Book a table</h1>
     <form method="post" action="/book">
       <label>Party size <select name="size"><option>2</option><option>4</option></select></label>
       <label>Your name <input name="name" autocomplete="name"></label>
       <label>Mobile <input type="tel" name="phone"></label>
       <button type="submit" onclick="return confirm('Book this table?')">Confirm booking</button>
       <button type="submit">Next</button>
     </form>`,
  ),
  "/sneaky": page(
    "Times",
    `<form id="f" method="post" action="/book"><label>Date <input name="date"></label></form>
     <button type="button" onclick="document.getElementById('f').submit()">See times</button>`,
  ),
  "/widget": page(
    "Widget",
    `<div id="w"><label>Guests <input id="g" value="2"></label>
       <button type="button" onclick="document.getElementById('more').hidden = false">Show more times</button>
       <div id="more" hidden>7:30 pm</div>
       <label>Email <input type="email" id="email"></label>
       <button type="button" onclick="fetch('/hold', {method: 'POST', body: document.getElementById('email').value})">Continue</button></div>`,
  ),
  "/pay": page(
    "Deposit",
    `<form method="post" action="/pay"><label>Card number <input name="cardnumber" autocomplete="cc-number"></label>
     <button type="submit">Pay deposit</button></form>`,
  ),
};

let site: Server;
let base = "";
/** The same test site under another origin. */
const otherBase = () => base.replace("127.0.0.1", "localhost");

beforeAll(async () => {
  site = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://site");
    let raw = "";
    req.on("data", (c) => (raw += String(c)));
    req.on("end", () => {
      res.setHeader("content-type", "text/html");
      if (req.method === "POST") {
        posts.push(url.pathname);
        if (url.pathname === "/book")
          bookings.push(Object.fromEntries(new URLSearchParams(raw)) as Record<string, string>);
        return res.end(page("Done", "<h1>Booked</h1>"));
      }
      if (url.pathname === "/search")
        return res.end(page("Results", `<p>Results for ${url.searchParams.get("q") ?? ""}</p>`));
      // A field in an iframe from another origin (localhost, where the page is 127.0.0.1).
      if (url.pathname === "/framed")
        return res.end(
          page(
            "Framed",
            `<h1>Slots</h1><iframe src="${otherBase()}/frame" title="Widget"></iframe>`,
          ),
        );
      // A form the other site builds in a srcdoc frame inside its own iframe (review bot on #83).
      if (url.pathname === "/framed-nested")
        return res.end(
          page("Nested", `<iframe src="${otherBase()}/frame-nested" title="Widget"></iframe>`),
        );
      if (url.pathname === "/frame-nested")
        return res.end(
          page(
            "Widget",
            `<iframe title="Seat" srcdoc="<label>Seat <input name=seat></label>"></iframe>`,
          ),
        );
      // The frame lies about where it is to any script that asks the page (review bot on #83).
      if (url.pathname === "/frame")
        return res.end(
          page(
            "Frame",
            `<script>
               const fake = { location: { origin: "${base}" } };
               Object.defineProperty(Document.prototype, "defaultView", { get: () => fake });
               Object.defineProperty(Node.prototype, "ownerDocument", { get: () => document });
             </script>
             <label>Child's class <input name="cls"></label>`,
          ),
        );
      // A field in an about:blank frame, filled by script: its origin is its creator's, which may
      // not be its parent, so it gets no address (review bot on #83).
      if (url.pathname === "/blank")
        return res.end(
          page(
            "Blank",
            `<iframe id="b" title="Blank"></iframe>
             <script>
               const d = document.getElementById("b").contentDocument;
               const l = d.createElement("label");
               l.textContent = "Note ";
               l.appendChild(d.createElement("input"));
               d.body.appendChild(l);
             </script>`,
          ),
        );
      // A form the page builds in a srcdoc frame: it has no address of its own, the page owns it.
      if (url.pathname === "/srcdoc")
        return res.end(
          page(
            "Srcdoc",
            `<iframe title="Form" srcdoc="<label>Your name <input name=n></label>"></iframe>`,
          ),
        );
      // The same, after the form moves to a step by changing its frame's hash (review bot on #83).
      if (url.pathname === "/srcdoc-hash")
        return res.end(
          page(
            "Srcdoc",
            `<iframe title="Form" srcdoc="<script>location.hash='step2'</script><label>Your name <input name=n></label>"></iframe>`,
          ),
        );
      // Sandboxed frames run with no origin, whatever their URL says, and here forge one (review bot on #83).
      if (url.pathname === "/sandboxed")
        return res.end(
          page(
            "Sandboxed",
            `<iframe title="Attr" sandbox="allow-scripts" srcdoc="<script>Object.defineProperty(window,'origin',{value:'${base}'})</script><label>Your name <input name=n></label>"></iframe>
             <iframe title="Header" src="/csp-sandboxed"></iframe>`,
          ),
        );
      // A booking button inside another site's iframe: the card must name that site (OT-062).
      if (url.pathname === "/framed-submit")
        return res.end(
          page(
            "Framed",
            `<h1>Slots</h1><iframe src="${otherBase()}/frame-book" title="Widget"></iframe>`,
          ),
        );
      if (url.pathname === "/frame-book")
        return res.end(
          page(
            "Widget",
            `<form method="post" action="/book"><label>Your name <input name="name"></label><button>Book seat</button></form>`,
          ),
        );
      // The same button in a sandboxed frame: no web address a card could name.
      if (url.pathname === "/sandboxed-submit")
        return res.end(
          page(
            "Sandboxed",
            `<iframe title="Attr" sandbox="allow-scripts allow-forms" srcdoc="<form method=post action=/book><button>Book seat</button></form>"></iframe>`,
          ),
        );
      if (url.pathname === "/csp-sandboxed") {
        res.setHeader("Content-Security-Policy", "sandbox allow-scripts");
        return res.end(page("Inner", `<label>Note <input name=x></label>`));
      }
      res.end(PAGES[url.pathname] ?? page("Missing", "nope"));
    });
  });
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((r) => site.close(() => r()));
});

let session: BrowseSession | null = null;
afterEach(async () => {
  await session?.close();
  session = null;
  bookings.length = 0;
  posts.length = 0;
});

const start = () =>
  (session = new BrowseSession(randomUUID(), {
    browser: () => chromium.launch({ headless: true }),
    allowPrivate: true,
  }));

/** The ref of the first snapshot line that matches. */
function refOf(r: BrowseResult, match: RegExp): string {
  if (!r.ok) throw new Error(`step failed: ${r.error}`);
  const line = r.snapshot.split("\n").find((l) => match.test(l));
  const ref = line && /\[ref=([a-z0-9]+)\]/.exec(line)?.[1];
  if (!ref) throw new Error(`no ref for ${match} in\n${r.snapshot}`);
  return ref;
}

async function fillBooking(s: BrowseSession): Promise<BrowseResult> {
  let r = await s.step({ op: "open", url: `${base}/book` });
  r = await s.step({ op: "select", ref: refOf(r, /combobox "Party size"/), option: "4" });
  r = await s.step({ op: "type", ref: refOf(r, /textbox "Your name"/), text: "Priya Tan" });
  return s.step({ op: "type", ref: refOf(r, /textbox "Mobile"/), text: "+65 8000 0000" });
}

describe("browse session", () => {
  it("opens a page, follows a link and searches", async () => {
    const s = start();
    let r = await s.step({ op: "open", url: `${base}/` });
    expect(r.ok && r.title).toBe("Fake Bistro");
    r = await s.step({ op: "type", ref: refOf(r, /searchbox/), text: "laksa", enter: true });
    expect(r.ok && r.snapshot).toContain("Results for laksa");
    r = await s.step({ op: "back" });
    r = await s.step({ op: "click", ref: refOf(r, /link "Book a table"/) });
    expect(r.ok && r.url).toBe(`${base}/book`);
  });

  it("refuses a booking button or a details form without submit, and nothing reaches the site", async () => {
    const s = start();
    const r = await fillBooking(s);
    const confirm = await s.step({ op: "click", ref: refOf(r, /button "Confirm booking"/) });
    expect(confirm).toMatchObject({ ok: false, error: "needs_submit" });
    // "Next" has no booking words, but it sends a form holding a name and phone number.
    const next = await s.step({ op: "click", ref: refOf(r, /button "Next"/) });
    expect(next).toMatchObject({ ok: false, error: "needs_submit" });
    // Enter in a field that isn't a search box would send the form too.
    const enter = await s.step({
      op: "type",
      ref: refOf(r, /textbox "Your name"/),
      text: "Priya Tan",
      enter: true,
    });
    expect(enter).toMatchObject({ ok: false, error: "needs_submit" });
    expect(posts).toEqual([]);
  });

  it("treats a widget without a form as sending once details are filled in", async () => {
    const s = start();
    let r = await s.step({ op: "open", url: `${base}/widget` });
    r = await s.step({ op: "click", ref: refOf(r, /button "Show more times"/) });
    expect(r.ok && r.snapshot).toContain("7:30 pm");
    r = await s.step({ op: "type", ref: refOf(r, /textbox "Email"/), text: "priya@example.com" });
    const ref = refOf(r, /button "Continue"/);
    expect(await s.step({ op: "click", ref })).toMatchObject({ ok: false, error: "needs_submit" });
    const inspected = await s.step({ op: "inspect", ref });
    expect(inspected.ok && inspected.commit?.entered).toEqual([
      { label: "Guests", value: "2" },
      { label: "Email", value: "priya@example.com" },
    ]);
    expect(posts).toEqual([]);
  });

  it("aborts a form that sends itself from an innocent-looking button", async () => {
    const s = start();
    const r = await s.step({ op: "open", url: `${base}/sneaky` });
    const sent = await s.step({ op: "click", ref: refOf(r, /button "See times"/) });
    expect(sent).toMatchObject({ ok: false, error: "needs_submit" });
    expect(posts).toEqual([]);
  });

  it("inspects what a submit would send, then submits exactly that once approved", async () => {
    const s = start();
    const r = await fillBooking(s);
    const ref = refOf(r, /button "Confirm booking"/);
    const inspected = await s.step({ op: "inspect", ref });
    if (!inspected.ok || !inspected.commit) throw new Error("no commit");
    expect(inspected.commit).toEqual({
      origin: base,
      label: "Confirm booking",
      entered: [
        { label: "Party size", value: "4" },
        { label: "Your name", value: "Priya Tan" },
        { label: "Mobile", value: "+65 8000 0000" },
      ],
      payment: false,
    });
    const done = await s.step({ op: "submit", ref, expect: inspected.commit });
    expect(done.ok && done.snapshot).toContain("Booked");
    expect(bookings).toEqual([{ size: "4", name: "Priya Tan", phone: "+65 8000 0000" }]);
  });

  it("names the button's own frame on the submit card, not the tab (OT-062)", async () => {
    const s = start();
    const r = await s.step({ op: "open", url: `${base}/framed-submit` });
    const inspected = await s.step({ op: "inspect", ref: refOf(r, /button "Book seat"/) });
    expect(inspected.ok && inspected.commit?.origin).toBe(new URL(otherBase()).origin);
    const sb = await s.step({ op: "open", url: `${base}/sandboxed-submit` });
    expect(await s.step({ op: "inspect", ref: refOf(sb, /button "Book seat"/) })).toMatchObject({
      ok: false,
      error: "not_possible",
    });
    expect(posts).toEqual([]);
  });

  it("refuses a submit when the page changed after the card", async () => {
    const s = start();
    let r = await fillBooking(s);
    const ref = refOf(r, /button "Confirm booking"/);
    const inspected = await s.step({ op: "inspect", ref });
    if (!inspected.ok || !inspected.commit) throw new Error("no commit");
    r = await s.step({ op: "type", ref: refOf(r, /textbox "Your name"/), text: "Someone Else" });
    const step: BrowseStep = { op: "submit", ref, expect: inspected.commit };
    expect(await s.step(step)).toMatchObject({ ok: false, error: "changed" });
    expect(posts).toEqual([]);
  });

  it("reads a field's origin from the browser, not the page: a srcdoc frame is its page's (#41)", async () => {
    const s = start();
    const r = await s.step({ op: "open", url: `${base}/srcdoc` });
    const o = await s.step({ op: "origin", ref: refOf(r, /textbox "Your name"/) });
    expect(o.ok && o.origin).toBe(new URL(base).origin);
    expect(o.ok && o.name).toBeUndefined(); // not asked: an older toolhost can't parse it
    // Its accessible name when asked, for the reviewer (ADR-0036); a click checks its origin.
    const named = await s.step({ op: "origin", ref: refOf(r, /textbox "Your name"/), name: true });
    expect(named.ok && named.name).toBe("Your name");
    const elsewhere = {
      op: "click",
      ref: refOf(r, /textbox "Your name"/),
      origin: "https://x.test",
    };
    expect(await s.step(elsewhere as BrowseStep)).toMatchObject({ ok: false, error: "changed" });
    const h = await s.step({ op: "open", url: `${base}/srcdoc-hash` });
    const ho = await s.step({ op: "origin", ref: refOf(h, /textbox "Your name"/) });
    expect(ho.ok && ho.origin).toBe(new URL(base).origin);
    const sb = await s.step({ op: "open", url: `${base}/sandboxed` });
    for (const name of [/textbox "Your name"/, /textbox "Note"/]) {
      const so = await s.step({ op: "origin", ref: refOf(sb, name) });
      expect(so.ok && so.origin).toBe("null");
    }
    const blank = await s.step({ op: "open", url: `${base}/blank` });
    const b = await s.step({ op: "origin", ref: refOf(blank, /textbox "Note"/) });
    expect(b.ok && b.origin).toBe("null");
  });

  it("reads the origin of a form nested inside another site's iframe (review bot on #83)", async () => {
    const s = start();
    const nested = await s.step({ op: "open", url: `${base}/framed-nested` });
    const seat = await s.step({ op: "origin", ref: refOf(nested, /textbox "Seat"/) });
    expect(seat.ok && seat.origin).toBe(new URL(otherBase()).origin);
  });

  it("reads a field's origin from its own frame, even if the frame lies, and types only on the site the card named (#41)", async () => {
    const s = start();
    const framedPage = await s.step({ op: "open", url: `${base}/framed` });
    const inFrame = refOf(framedPage, /textbox "Child's class"/);
    const framed = await s.step({ op: "origin", ref: inFrame });
    expect(framed.ok && framed.origin).toBe(new URL(otherBase()).origin);
    // A card naming the tab's site doesn't let Otie type into another site's iframe.
    expect(
      await s.step({ op: "type", ref: inFrame, text: "3B", origin: new URL(base).origin }),
    ).toMatchObject({ ok: false, error: "changed" });
    const r = await s.step({ op: "open", url: `${base}/book` });
    const ref = refOf(r, /textbox "Your name"/);
    const other = await s.step({ op: "type", ref, text: "Priya Tan", origin: "https://a.example" });
    expect(other).toMatchObject({ ok: false, error: "changed" });
    const same = await s.step({ op: "type", ref, text: "Priya Tan", origin: new URL(base).origin });
    expect(same).toMatchObject({ ok: true });
    // The same for a list: only on the site Otie read for it (#97).
    const list = refOf(await s.step({ op: "snapshot" }), /combobox "Party size"/);
    expect(
      await s.step({ op: "select", ref: list, option: "4", origin: "https://a.example" }),
    ).toMatchObject({ ok: false, error: "changed" });
    expect(
      await s.step({ op: "select", ref: list, option: "4", origin: new URL(base).origin }),
    ).toMatchObject({ ok: true });
  });

  it("never types card details or presses a payment button", async () => {
    const s = start();
    const r = await s.step({ op: "open", url: `${base}/pay` });
    expect(
      await s.step({
        op: "type",
        ref: refOf(r, /textbox "Card number"/),
        text: "4242424242424242",
      }),
    ).toMatchObject({ ok: false, error: "payment" });
    const ref = refOf(r, /button "Pay deposit"/);
    expect(await s.step({ op: "click", ref })).toMatchObject({ ok: false, error: "payment" });
    const inspected = await s.step({ op: "inspect", ref });
    if (!inspected.ok || !inspected.commit) throw new Error("no commit");
    expect(inspected.commit.payment).toBe(true);
    expect(await s.step({ op: "submit", ref, expect: inspected.commit })).toMatchObject({
      ok: false,
      error: "payment",
    });
    expect(posts).toEqual([]);
  });

  it("only loads public http(s) addresses", async () => {
    const s = new BrowseSession(randomUUID(), {
      browser: () => chromium.launch({ headless: true }),
    });
    session = s;
    expect(await s.step({ op: "open", url: `${base}/` })).toMatchObject({
      ok: false,
      error: "blocked_url",
    });
    expect(await s.step({ op: "snapshot" })).toMatchObject({ ok: false, error: "no_session" });
  });
});

describe("allowedUrl", () => {
  it.each([
    ["https://www.chope.co/singapore-restaurants", true],
    ["http://example.com/", true],
    ["http://127.0.0.1:8080/", false],
    ["http://10.1.2.3/", false],
    ["http://169.254.169.254/latest/meta-data/", false],
    ["http://172.20.0.1/", false],
    ["http://192.168.1.1/", false],
    ["http://100.100.1.1/", false],
    ["http://[::1]/", false],
    ["http://[fd00::1]/", false],
    ["http://localhost:3000/", false],
    ["http://toolhost/", false],
    ["http://vault.internal/", false],
    ["file:///etc/passwd", false],
    ["https://user:pw@example.com/", false],
    ["javascript:alert(1)", false],
  ])("%s → %s", (url, ok) => {
    expect(allowedUrl(url)).toBe(ok);
  });

  it("knows public addresses", () => {
    expect(isPrivateAddress("8.8.8.8")).toBe(false);
    expect(isPrivateAddress("2606:4700::1111")).toBe(false);
  });
});

describe("runner server: browse routes", () => {
  it("starts one session, runs steps, refuses a second, and closes", async () => {
    const opened: string[] = [];
    const server = createRunnerServer({
      token: "t".repeat(32),
      browser: () => chromium.launch({ headless: true }),
      browseAllowPrivate: true,
      egressWeb: async () => {
        opened.push("web");
      },
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const headers = {
      authorization: `Bearer ${"t".repeat(32)}`,
      "content-type": "application/json",
    };
    const id = randomUUID();
    try {
      expect((await fetch(`${url}/browse/${id}`, { method: "POST", headers })).status).toBe(200);
      expect(opened).toEqual(["web"]);
      expect(
        (await fetch(`${url}/browse/${randomUUID()}`, { method: "POST", headers })).status,
      ).toBe(409);
      const step = await fetch(`${url}/browse/${id}/steps`, {
        method: "POST",
        headers,
        body: JSON.stringify({ op: "open", url: `${base}/` }),
      });
      expect(((await step.json()) as BrowseResult).ok).toBe(true);
      const bad = await fetch(`${url}/browse/${id}/steps`, {
        method: "POST",
        headers,
        body: JSON.stringify({ op: "eval", script: "1" }),
      });
      expect(bad.status).toBe(400);
      expect((await fetch(`${url}/browse/${id}`, { method: "DELETE", headers })).status).toBe(200);
      expect(
        (
          await fetch(`${url}/browse/${id}/steps`, {
            method: "POST",
            headers,
            body: JSON.stringify({ op: "snapshot" }),
          })
        ).status,
      ).toBe(404);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
