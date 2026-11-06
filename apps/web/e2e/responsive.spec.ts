// The audits run in the browser through page.evaluate, which sends one self-contained function:
// their helpers have to live inside them.
/* eslint-disable unicorn/consistent-function-scoping */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { uuidv7 } from "@rift/core";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { EDGE, seedEdges, WORD } from "./responsive-seed";
import {
  adminUrl,
  appUrl,
  type Route,
  ROUTES,
  SESSIONS,
  seedAll,
  sgt,
  SLS_CHECK,
  SLS_ITEM,
  WEEK_IDS,
} from "./visual-seed";

/**
 * Responsive layout (docs/design/otie-ui-integration.md §2.4, §2.6): every route and state of the
 * portal, at every width from 320 to 1920, at the breakpoint edges (759/760, 1099/1100,
 * 1279/1280), in phone landscape and on a short screen, with measured assertions rather than
 * screenshots alone:
 *
 * - no sideways page scroll, and nothing escaping the viewport;
 * - no text or control spilling out of its card, chip, button or bubble;
 * - no text clipped by a fixed box (truncation with an ellipsis is deliberate and allowed);
 * - no two controls on top of each other;
 * - images within bounds and not stretched;
 * - tap targets of at least 44 × 44 on touch widths (a small button's `::after` hit area counts;
 *   links inside a sentence are exempt, as in WCAG 2.5.8);
 * - inputs at 16 px or more on touch widths (iOS zooms into smaller ones);
 * - the fixed tab bar and sticky bars never cover the end of the page or each other;
 * - open drawers and dialogs fit the screen and scroll inside;
 * - every focused control has a visible ring and isn't hidden under a sticky bar.
 *
 * The shared seed (visual-seed.ts) plus long, empty, child and expired cases (responsive-seed.ts).
 * Run through `pnpm e2e:responsive` (scripts/e2e/visual.sh with VISUAL_SPEC). Env:
 *   RESPONSIVE_OUT    where the findings go (default /tmp/otie-responsive): one JSON per route
 *   RESPONSIVE_SHOTS  set to 1 for full-page screenshots at 320, 390, 768, 1024 and 1440
 */
test.skip(!adminUrl || !appUrl, "needs RIFT_E2E_DATABASE_URL and RIFT_E2E_APP_DATABASE_URL");

const OUT = process.env["RESPONSIVE_OUT"] ?? "/tmp/otie-responsive";
const SHOTS = process.env["RESPONSIVE_SHOTS"] === "1";
const KEY_WIDTHS = new Set([320, 390, 768, 1024, 1440]);

interface Viewport {
  w: number;
  h: number;
  label?: string;
}
/** Touch devices: phones, phone landscape and tablets (one context, `isMobile` + `hasTouch`). */
const TOUCH: Viewport[] = [
  { w: 320, h: 568 },
  { w: 360, h: 740 },
  { w: 375, h: 667 },
  { w: 390, h: 844 },
  { w: 414, h: 896 },
  { w: 430, h: 932 },
  { w: 600, h: 960 },
  { w: 759, h: 1000 },
  { w: 760, h: 1000 },
  { w: 768, h: 1024 },
  { w: 820, h: 1180 },
  { w: 1024, h: 768 },
  { w: 844, h: 390, label: "landscape" },
];
/** Desktop (mouse), including the breakpoint edges and a short window. */
const DESK: Viewport[] = [
  { w: 1099, h: 900 },
  { w: 1100, h: 900 },
  { w: 1279, h: 800 },
  { w: 1280, h: 800 },
  { w: 1440, h: 900 },
  { w: 1920, h: 1080 },
  { w: 1280, h: 600, label: "short" },
];

/** Who a route is seen as: a session from the shared seed or the edge seed. */
type As = "maya" | "out" | `step:${string}` | "long" | "empty" | "child";
interface Case {
  name: string;
  path: string;
  as: As;
}

const fromShared = (r: Route): Case => ({
  name: r.name,
  path: r.path,
  as: !r.signedIn ? "out" : r.as ? `step:${r.as}` : "maya",
});

/** Routes and states beyond the shared list: long content, empty, child, errors and expiry. */
const EXTRA: Case[] = [
  // Long content at the real limits.
  ...(
    [
      ["home", "/home"],
      ["approvals", "/approvals"],
      ["family", "/family"],
      ["family-member", "/family?member=:longmember"],
      ["family-co-admin", "/family?member=:longco"],
      ["family-adult", "/family?member=:longadult"],
      ["family-role-refused", "/family?member=:longadult&error=not_allowed"],
      ["family-invite", "/family?invite=1"],
      ["connections", "/connections"],
      ["connections-groups", "/connections?groups=:longlink"],
      [
        "connections-remove",
        `/connections/remove?account=anastasia.maximiliana.${WORD.toLowerCase()}%40example.com`,
      ],
      ["vault", "/vault"],
      ["vault-item", "/vault?item=:longvaultitem"],
      ["automations", "/automations"],
      ["tasks", "/tasks"],
      ["settings", "/settings"],
      ["settings-leave", "/settings/leave"],
      ["week", "/p/week"],
      ["week-item", "/p/week?item=:longweekitem"],
      ["school", "/p/school/:longschool"],
      ["trip", "/p/trip/:longtrip"],
      ["trip-item", "/p/trip/:longtrip?item=:longtripitem"],
      ["profile", "/profile"],
      ["account", "/account"],
    ] as const
  ).map(([name, p]) => ({ name: `long-${name}`, path: p, as: "long" as const })),
  // A family with nothing yet.
  ...(
    [
      ["home", "/home"],
      ["approvals", "/approvals"],
      ["family", "/family"],
      ["connections", "/connections"],
      ["vault", "/vault"],
      ["automations", "/automations"],
      ["tasks", "/tasks"],
      ["settings", "/settings"],
      ["week", "/p/week"],
      ["profile", "/profile"],
    ] as const
  ).map(([name, p]) => ({ name: `empty-${name}`, path: p, as: "empty" as const })),
  // A child signed in.
  ...(
    [
      ["home", "/home"],
      ["approvals", "/approvals"],
      ["family", "/family"],
      ["vault", "/vault"],
      ["week", "/p/week"],
      ["school", "/p/school/aarav"],
      ["vault-check", `/vault/check/${SLS_CHECK}`],
    ] as const
  ).map(([name, p]) => ({ name: `child-${name}`, path: p, as: "child" as const })),
  // More states of Maya's pages.
  { name: "vault-add", path: "/vault/add", as: "maya" },
  { name: "vault-add-replace", path: `/vault/add?replace=${SLS_ITEM}`, as: "maya" },
  { name: "vault-error", path: "/vault?error=duplicate&saved=1", as: "maya" },
  { name: "vault-check-expired", path: "/vault/check/:expiredCheck", as: "maya" },
  { name: "vault-check-done", path: "/vault/check/:doneCheck", as: "maya" },
  { name: "vault-check-missing", path: `/vault/check/${uuidv7()}`, as: "maya" },
  { name: "automations-add", path: "/automations?add=1", as: "maya" },
  { name: "week-day", path: `/p/week?day=${sgt(2, 12).slice(0, 10)}`, as: "maya" },
  { name: "school-late", path: "/p/school/aarav?show=late", as: "maya" },
  { name: "school-missing", path: "/p/school/nobody", as: "maya" },
  { name: "trip-missing", path: `/p/trip/${uuidv7()}`, as: "maya" },
  { name: "connections-error", path: "/connections?error=remove", as: "maya" },
  {
    name: "connections-removed",
    path: "/connections?removed=maya.visual%40example.com",
    as: "maya",
  },
  { name: "reconnect", path: "/reconnect/:reconnect", as: "out" },
  // Signed out: errors, expiry and one-off pages.
  { name: "join-bad", path: "/join/not-a-real-invite-token", as: "out" },
  { name: "join-expired", path: "/join/:expiredInvite", as: "out" },
  { name: "join-revoked", path: "/join/:revokedInvite", as: "out" },
  { name: "reconnect-bad", path: "/reconnect/not-a-real-link", as: "out" },
  { name: "unsubscribe", path: "/email/unsubscribe?t=not-a-real-token", as: "out" },
  { name: "unsubscribe-done", path: "/email/unsubscribe?done=1", as: "out" },
  { name: "signin-failed", path: "/signin?error=failed", as: "out" },
  { name: "signin-cancelled", path: "/signin?error=cancelled", as: "out" },
  { name: "start-failed", path: "/start?error=failed", as: "out" },
  { name: "connected-error", path: "/connected?state=error&app=gmail", as: "out" },
  { name: "connected-expired", path: "/connected?state=expired", as: "out" },
  { name: "fake-google", path: "/dev/google?state=responsive-seed-state", as: "out" },
  { name: "start-sharing-error", path: "/start/sharing?error=review", as: "step:sharing" },
  { name: "start-accounts-error", path: "/start/accounts?error=1", as: "step:accounts" },
  { name: "start-school-error", path: "/start/school?error=1&saved=1", as: "step:school" },
];

const CASES: Case[] = [...ROUTES.map(fromShared), ...EXTRA];

const ids: Record<string, string> = {};
const sessions: Record<string, string> = {};
// Shared and edge ids together (`routeUrl` alone would blank the edge ones).
const url = (p: string) =>
  p.replace(/:(\w+)/g, (_, k: string) => {
    if (!ids[k]) throw new Error(`no seeded id for :${k} in ${p}`);
    return ids[k];
  });

test.beforeAll(async () => {
  test.setTimeout(300_000);
  sessions["maya"] = await seedAll();
  await seedEdges(sessions["maya"]);
  Object.assign(ids, WEEK_IDS, EDGE);
  for (const [k, v] of Object.entries(SESSIONS)) sessions[`step:${k}`] = v;
  for (const k of ["long", "empty", "child"] as const) sessions[k] = EDGE[k] ?? "";
  mkdirSync(OUT, { recursive: true });
});

interface Finding {
  check: string;
  what: string;
  detail: string;
}

/**
 * Measures the page as it is drawn. Runs in the browser: no closures over test code. `w` is the
 * width we set (a mobile browser can widen its layout viewport to fit overflowing content, so
 * `innerWidth` alone could hide the very overflow we look for).
 */
function audit({ w, h, touch }: { w: number; h: number; touch: boolean }): Finding[] {
  const out: Finding[] = [];
  const seen = new Set<string>();
  const push = (check: string, el: Element | null, detail: string) => {
    const what = el ? describe(el) : "page";
    const key = `${check}|${what}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ check, what, detail });
  };
  function describe(el: Element): string {
    const parts: string[] = [];
    let e: Element | null = el;
    for (let i = 0; e && i < 3 && e !== document.body; i++, e = e.parentElement) {
      const cls = [...e.classList]
        .filter((c) => c.startsWith("otie-") || /^(flex|grid|truncate|min-w-0)$/.test(c))
        .slice(0, 2);
      parts.unshift(
        e.tagName.toLowerCase() + (e.id ? `#${e.id}` : "") + cls.map((c) => `.${c}`).join(""),
      );
    }
    const label =
      el.getAttribute("aria-label") ??
      (el as HTMLElement).innerText?.replace(/\s+/g, " ").trim().slice(0, 48) ??
      "";
    return `${parts.join(" > ")}${label ? ` "${label}"` : ""}`;
  }
  // One computed style per element per pass (the ancestor walks below ask many times).
  const styles = new Map<Element, CSSStyleDeclaration>();
  const cs = (el: Element) => {
    let s = styles.get(el);
    if (!s) styles.set(el, (s = getComputedStyle(el)));
    return s;
  };
  const visible = (el: Element): boolean => {
    if (!(el as HTMLElement).checkVisibility?.({ opacityProperty: true, visibilityProperty: true }))
      return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  /** Visually hidden on purpose (`sr-only`, the skip link off-screen). */
  const srOnly = (el: Element): boolean => {
    for (let e: Element | null = el; e; e = e.parentElement) {
      const s = cs(e);
      if (s.clipPath === "inset(50%)" || (s.clip !== "auto" && s.position === "absolute"))
        return true;
      if (e.classList.contains("sr-only") || e.classList.contains("otie-skip")) return true;
    }
    return false;
  };
  /** The nearest ancestor that clips sideways (its own scroller or overflow box), if any. */
  const clipper = (el: Element): Element | null => {
    for (let e = el.parentElement; e && e !== document.documentElement; e = e.parentElement) {
      const s = cs(e);
      if (e === document.body) return null;
      if (s.overflowX !== "visible") return e;
    }
    return null;
  };
  const fixedAncestor = (el: Element): Element | null => {
    for (let e: Element | null = el; e && e !== document.body; e = e.parentElement) {
      const p = cs(e).position;
      if (p === "fixed" || p === "sticky") return e;
    }
    return null;
  };
  const inOpenDialog = () => document.querySelector("dialog[open]");
  const root = inOpenDialog() ?? document.body;
  const all = [...root.querySelectorAll("*")].filter(
    (el) => !["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "BR"].includes(el.tagName),
  );
  const shown = all.filter((el) => visible(el) && !srOnly(el));

  // 1. Sideways page scroll.
  const sw = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
  if (sw > w + 1) push("page-overflow", null, `scrollWidth ${sw} > ${w}`);

  // 2. Escaping the viewport (not held by a scroller), and spilling out of a box.
  const hasText = (el: Element) =>
    [...el.childNodes].some((n) => n.nodeType === 3 && (n.textContent ?? "").trim() !== "");
  const isBox = (e: Element) => {
    const s = cs(e);
    return (
      (s.backgroundColor !== "rgba(0, 0, 0, 0)" && s.backgroundColor !== "transparent") ||
      parseFloat(s.borderLeftWidth) > 0 ||
      parseFloat(s.borderRightWidth) > 0
    );
  };
  for (const el of shown) {
    if (el.closest(".otie-head-rule, .otie-rule-l, .otie-rule-r")) continue;
    const r = el.getBoundingClientRect();
    const clip = clipper(el);
    if (!clip && (r.right > w + 1 || r.left < -1))
      push("escapes-viewport", el, `x ${Math.round(r.left)}..${Math.round(r.right)} of ${w}`);
    // A leaf with text or a control, spilling out of its nearest box (card, chip, button).
    const leaf =
      hasText(el) || el.matches("button, a[href], input, select, textarea, img, svg, [role]");
    // A modal <dialog> renders in the top layer, outside whatever box holds it in the DOM.
    if (!leaf || el.matches("dialog")) continue;
    for (let e = el.parentElement; e && e !== document.body; e = e.parentElement) {
      if (!isBox(e)) continue;
      const b = e.getBoundingClientRect();
      if (r.right > b.right + 1.5 || r.left < b.left - 1.5) {
        const s = cs(e);
        if (s.overflowX === "visible")
          push(
            "spills-out-of-box",
            el,
            `x ${Math.round(r.left)}..${Math.round(r.right)} outside ${describe(e)} ${Math.round(b.left)}..${Math.round(b.right)}`,
          );
      }
      break;
    }
  }

  // 3. Text cut off by a box that doesn't scroll (an ellipsis is deliberate: recorded, not failed).
  for (const el of shown) {
    if (!(el as HTMLElement).innerText?.trim() || el.closest("[aria-hidden=true]")) continue;
    const s = cs(el);
    const he = el as HTMLElement;
    const clipsX = s.overflowX === "hidden" || s.overflowX === "clip";
    const clipsY = s.overflowY === "hidden" || s.overflowY === "clip";
    // A word too long for its box runs out of it and over whatever sits beside it.
    // (The text's own box, not scrollWidth: hit layers and bubble tails are absolute pseudos.)
    if (!clipsX && hasText(el) && !el.matches("input, select, textarea")) {
      const box = el.getBoundingClientRect();
      const left = box.left + parseFloat(s.borderLeftWidth);
      const right = box.right - parseFloat(s.borderRightWidth);
      for (const n of el.childNodes) {
        if (n.nodeType !== 3 || !(n.textContent ?? "").trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(n);
        const t = range.getBoundingClientRect();
        if (t.width > 0 && (t.right > right + 1 || t.left < left - 1)) {
          push(
            "text-overflows-box",
            el,
            `text ${Math.round(t.left)}..${Math.round(t.right)} in ${Math.round(left)}..${Math.round(right)}`,
          );
          break;
        }
      }
    }
    if (clipsX && he.scrollWidth > he.clientWidth + 1) {
      if (s.textOverflow === "ellipsis") push("truncated", el, "ellipsis (deliberate)");
      else if (!el.closest(".otie-words")) {
        // Name the deepest descendant that reaches past the clipping edge.
        const edge = el.getBoundingClientRect().right;
        const culprit = [...el.querySelectorAll("*")]
          .filter((d) => d.getBoundingClientRect().right > edge + 1 && visible(d))
          .at(-1);
        push(
          "text-clipped",
          el,
          `scrollWidth ${he.scrollWidth} > ${he.clientWidth}${culprit ? `; widest: ${describe(culprit)}` : ""}`,
        );
      }
    }
    if (
      clipsY &&
      he.scrollHeight > he.clientHeight + 2 &&
      s.webkitLineClamp === "none" &&
      !el.closest(".otie-words")
    )
      push("text-clipped", el, `scrollHeight ${he.scrollHeight} > ${he.clientHeight}`);
  }

  // 4. Images and media within bounds and in proportion.
  for (const el of shown.filter((e) => e.matches("img, video, canvas, iframe, picture"))) {
    const r = el.getBoundingClientRect();
    if (!clipper(el) && (r.right > w + 1 || r.left < -1))
      push("media-out-of-bounds", el, `x ${Math.round(r.left)}..${Math.round(r.right)}`);
    if (el instanceof HTMLImageElement && el.naturalWidth > 0 && cs(el).objectFit === "fill") {
      const want = el.naturalWidth / el.naturalHeight;
      const got = r.width / r.height;
      if (Math.abs(got / want - 1) > 0.06)
        push("media-stretched", el, `drawn ${got.toFixed(2)} vs ${want.toFixed(2)}`);
    }
  }

  // Controls: what can be tapped or typed into.
  const CONTROL =
    "a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=switch], [role=tab], [role=checkbox], [role=radio], [role=link], [tabindex]:not([tabindex='-1'])";
  // An input drawn invisible over its styled label (switches, segmented options) is tapped
  // through the label, so it counts with the label's box.
  const overlays = all.filter(
    (el) =>
      el.matches("input[type=checkbox], input[type=radio]") &&
      cs(el).opacity === "0" &&
      el.closest("label") &&
      visible(el.closest("label") as Element),
  );
  const controls = [
    ...shown.filter((el) => el.matches(CONTROL) && !el.closest("[inert]")),
    ...overlays,
  ];
  /** A link inside running text (WCAG 2.5.8's inline exception). */
  const inline = (el: Element) => {
    if (!el.matches("a")) return false;
    if (cs(el).display !== "inline") return false;
    const block = el.parentElement;
    if (!block) return false;
    const text = (block.textContent ?? "").replace(el.textContent ?? "", "").trim();
    return text.length > 0;
  };
  /** The control's hit area: its box, a label wrapping a hidden input, or a `::after` overlay. */
  const target = (el: Element): DOMRect => {
    let r = el.getBoundingClientRect();
    if (el.matches("input[type=checkbox], input[type=radio]")) {
      const label =
        el.closest("label") ?? (el.id ? document.querySelector(`label[for="${el.id}"]`) : null);
      if (label) r = label.getBoundingClientRect();
    }
    for (const pseudo of ["::after", "::before"]) {
      const p = getComputedStyle(el, pseudo);
      if (p.content === "none" || p.position !== "absolute") continue;
      const px = (v: string) => (v.endsWith("px") ? parseFloat(v) : 0);
      const [t, ri, b, l] = [p.top, p.right, p.bottom, p.left].map(px) as [
        number,
        number,
        number,
        number,
      ];
      r = new DOMRect(
        Math.min(r.left, r.left + l),
        Math.min(r.top, r.top + t),
        Math.max(r.width, r.width - l - ri),
        Math.max(r.height, r.height - t - b),
      );
    }
    return r;
  };

  // 5. Tap targets on touch screens.
  if (touch)
    for (const el of controls) {
      if (inline(el) || el.matches("[tabindex]:not(a, button, input, select, textarea, summary)"))
        continue;
      if (el.matches("input[type=checkbox], input[type=radio]") && srOnly(el)) continue;
      const r = target(el);
      if (r.width < 43.5 || r.height < 43.5)
        push("tap-target", el, `${Math.round(r.width)}×${Math.round(r.height)}`);
    }

  // 6. iOS zooms into inputs under 16 px.
  if (touch)
    for (const el of shown.filter((e) =>
      e.matches(
        "input:not([type=checkbox], [type=radio], [type=hidden], [type=submit], [type=button], [type=range], [type=color]), select, textarea",
      ),
    )) {
      const size = parseFloat(cs(el).fontSize);
      if (size < 16) push("input-font", el, `${size}px`);
    }

  // 7. Two controls on top of each other (fixed and sticky bars are checked on their own).
  const flow = controls.filter((el) => !fixedAncestor(el));
  for (let i = 0; i < flow.length; i++)
    for (let j = i + 1; j < flow.length; j++) {
      const a = flow[i] as Element;
      const b = flow[j] as Element;
      if (a.contains(b) || b.contains(a)) continue;
      if (a.matches("label") || b.matches("label")) continue;
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      const x = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
      const y = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
      if (x > 2 && y > 2)
        push("controls-overlap", a, `with ${describe(b)} (${Math.round(x)}×${Math.round(y)})`);
    }

  // 7b. A tap on a control's centre reaches that control, not a neighbour's tap layer or a box
  // drawn over it (controls under the fixed and sticky bars are the bars' own check).
  const bars0 = (el: Element) => {
    for (let e: Element | null = el; e && e !== document.body; e = e.parentElement) {
      const p = cs(e).position;
      if (p === "fixed" || p === "sticky") return e;
    }
    return null;
  };
  for (const el of controls) {
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    if (x < 0 || y < 0 || x > w || y > h || r.width < 2 || r.height < 2) continue;
    const scroller = clipper(el);
    if (scroller) {
      const sr = scroller.getBoundingClientRect();
      if (x < sr.left || x > sr.right || y < sr.top || y > sr.bottom) continue;
    }
    const hit = document.elementFromPoint(x, y);
    if (!hit || el.contains(hit) || hit.contains(el)) continue;
    // A label (or the overlay input it wraps) hits as one.
    const label = el.closest("label");
    if (label && (label.contains(hit) || hit === label)) continue;
    const hb = bars0(hit);
    if (hb && !hb.contains(el)) continue;
    push("tap-stolen", el, `centre lands on ${describe(hit)}`);
  }

  // 8. Open drawers and dialogs fit the screen and scroll inside.
  for (const d of document.querySelectorAll("dialog[open]")) {
    const r = d.getBoundingClientRect();
    if (r.left < -1 || r.right > w + 1 || r.top < -1 || r.bottom > h + 1)
      push(
        "dialog-fit",
        d,
        `${Math.round(r.left)},${Math.round(r.top)} to ${Math.round(r.right)},${Math.round(r.bottom)} in ${w}×${h}`,
      );
    const de = d as HTMLElement;
    const s = cs(d);
    if (de.scrollHeight > de.clientHeight + 1 && !/(auto|scroll)/.test(s.overflowY)) {
      const inner = [...d.querySelectorAll("*")].some(
        (e) =>
          /(auto|scroll)/.test(cs(e).overflowY) &&
          (e as HTMLElement).scrollHeight > (e as HTMLElement).clientHeight,
      );
      if (!inner)
        push("dialog-scroll", d, `content ${de.scrollHeight} in ${de.clientHeight}, no scroller`);
    }
  }

  // 9. Fixed and sticky bars: a control in one bar is never under another bar (a fade or
  // padding overlapping is fine; what you tap is what counts, so z-order decides).
  const bars = shown.filter((el) => {
    const p = cs(el).position;
    return (p === "fixed" || p === "sticky") && !el.matches("dialog") && !el.closest("dialog");
  });
  for (const a of bars)
    for (const c of controls.filter((x) => a.contains(x))) {
      const rc = c.getBoundingClientRect();
      for (const b of bars) {
        if (b === a || b.contains(a) || a.contains(b)) continue;
        const rb = b.getBoundingClientRect();
        const x0 = Math.max(rc.left, rb.left);
        const x1 = Math.min(rc.right, rb.right);
        const y0 = Math.max(rc.top, rb.top);
        const y1 = Math.min(rc.bottom, rb.bottom);
        if (x1 - x0 <= 2 || y1 - y0 <= 2) continue;
        const hit = document.elementFromPoint((x0 + x1) / 2, (y0 + y1) / 2);
        if (hit && b.contains(hit))
          push("bars-overlap", c, `under ${describe(b)} by ${Math.round(y1 - y0)}px`);
      }
    }
  return out;
}

/** At the very bottom: the last control and last text of the page sit above any fixed bar. */
function auditEnd({ w }: { w: number }): Finding[] {
  const out: Finding[] = [];
  if (document.querySelector("dialog[open]")) return out;
  const bars = [...document.querySelectorAll("body *")].filter((el) => {
    const s = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return (
      s.position === "fixed" &&
      r.height > 0 &&
      r.width > w / 2 &&
      r.bottom >= innerHeight - 1 &&
      !el.matches("dialog")
    );
  });
  if (bars.length === 0) return out;
  const top = Math.min(...bars.map((b) => b.getBoundingClientRect().top));
  const main = document.querySelector("main") ?? document.body;
  const items = [
    ...main.querySelectorAll("a[href], button, input, select, textarea, p, li, h2, h3"),
  ].filter((el) => {
    const r = el.getBoundingClientRect();
    return (
      r.height > 0 &&
      getComputedStyle(el).visibility !== "hidden" &&
      !bars.some((b) => b.contains(el))
    );
  });
  const last = items.at(-1);
  if (last) {
    const r = last.getBoundingClientRect();
    if (r.bottom > top + 1)
      out.push({
        check: "covered-by-bar",
        what: `${last.tagName.toLowerCase()} "${(last as HTMLElement).innerText.slice(0, 40)}"`,
        detail: `bottom ${Math.round(r.bottom)} under the bar at ${Math.round(top)}`,
      });
  }
  return out;
}

/** Tab through the page: every focused control shows a ring and isn't under a sticky bar. */
async function auditFocus(page: Page, steps = 30): Promise<Finding[]> {
  const out: Finding[] = [];
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    window.scrollTo(0, 0);
  });
  for (let i = 0; i < steps; i++) {
    await page.keyboard.press("Tab");
    const f = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const s = getComputedStyle(el);
      const ring =
        (s.outlineStyle !== "none" && parseFloat(s.outlineWidth) >= 2) ||
        (s.boxShadow !== "none" && /\d+px \d+px 0px \d+px|0px 0px 0px [2-9]/.test(s.boxShadow));
      // Peer-styled inputs show their ring on a sibling or label.
      const peer =
        el.matches("input") &&
        [
          ...(el.parentElement ? [...el.parentElement.children] : []).filter(
            (sib) => sib.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING,
          ),
          el.closest("label"),
        ].some((p) => {
          if (!p) return false;
          const ps = getComputedStyle(p);
          return (
            (ps.outlineStyle !== "none" && parseFloat(ps.outlineWidth) >= 2) ||
            ps.boxShadow !== "none"
          );
        });
      const r = el.getBoundingClientRect();
      const label = (el.getAttribute("aria-label") ?? el.innerText ?? el.tagName)
        .replace(/\s+/g, " ")
        .slice(0, 40);
      // Fully hidden only (WCAG 2.4.11): every probe point inside it lands on a sticky or fixed
      // bar that isn't the control's own (z-order counts, so a skip link above the bar passes).
      const bar = (e: Element | null) => {
        for (let b = e; b && b !== document.body; b = b.parentElement) {
          const p = getComputedStyle(b).position;
          if ((p === "fixed" || p === "sticky") && !b.contains(el) && !b.matches("dialog"))
            return true;
        }
        return false;
      };
      const probes = [
        [r.left + r.width / 2, r.top + r.height / 2],
        [r.left + 2, r.top + 2],
        [r.right - 2, r.bottom - 2],
      ] as const;
      const covered =
        r.bottom > 0 &&
        r.top < innerHeight &&
        probes.every(([x, y]) => bar(document.elementFromPoint(x, y)));
      return { label, ring: ring || peer, covered, tag: el.tagName.toLowerCase() };
    });
    if (!f) continue;
    if (!f.ring)
      out.push({ check: "focus-ring", what: `${f.tag} "${f.label}"`, detail: "no visible ring" });
    if (f.covered)
      out.push({
        check: "focus-covered",
        what: `${f.tag} "${f.label}"`,
        detail: "under a sticky bar",
      });
  }
  return out;
}

async function contextFor(browser: Browser, baseURL: string, c: Case, v: Viewport, touch: boolean) {
  const context = await browser.newContext({
    viewport: { width: v.w, height: v.h },
    isMobile: touch,
    hasTouch: touch,
    deviceScaleFactor: 1,
    reducedMotion: "reduce",
  });
  if (c.as !== "out")
    await context.addCookies([{ name: "rift_session", value: sessions[c.as] ?? "", url: baseURL }]);
  return context;
}

/** Two frames, then every (reduced-motion) animation at its end: a dialog has slid in. */
const settle = (page: Page) =>
  page.evaluate(async () => {
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null))));
    await Promise.all(
      document.getAnimations().map((a) => (a.playState === "running" ? a.finished : null)),
    ).catch(() => undefined);
  });

const vpName = (v: Viewport) => `${v.w}x${v.h}${v.label ? ` (${v.label})` : ""}`;

for (const c of CASES)
  test(`${c.name}: fits, no overlap, tap targets and focus at every width`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(240_000);
    const findings: Array<Finding & { at: string }> = [];
    for (const [list, touch] of [
      [TOUCH, true],
      [DESK, false],
    ] as const) {
      const first = list[0] as Viewport;
      const context = await contextFor(browser, baseURL ?? "", c, first, touch);
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const res = await page.goto(url(c.path), { waitUntil: "networkidle" });
      expect(res?.status() ?? 0, `${c.path} loads`).toBeLessThan(500);
      for (const v of list) {
        await page.setViewportSize({ width: v.w, height: v.h });
        await page.evaluate(() => {
          (document.activeElement as HTMLElement | null)?.blur();
          window.scrollTo(0, 0);
        });
        await settle(page);
        const at = vpName(v);
        for (const f of await page.evaluate(audit, { w: v.w, h: v.h, touch }))
          findings.push({ ...f, at });
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        await settle(page);
        for (const f of await page.evaluate(auditEnd, { w: v.w })) findings.push({ ...f, at });
        if (SHOTS && KEY_WIDTHS.has(v.w) && !v.label) {
          await page.evaluate(() => window.scrollTo(0, 0));
          await page.screenshot({
            path: path.join(OUT, "shots", `${c.name}-${v.w}.png`),
            fullPage: true,
          });
        }
        if (v.w === 390 || v.w === 1440)
          for (const f of await auditFocus(page)) findings.push({ ...f, at });
      }
      for (const e of errors)
        findings.push({ check: "page-error", what: "page", detail: e, at: "" });
      await context.close();
    }
    // Group by check and element: one line per problem, with the sizes it shows at.
    const grouped = new Map<
      string,
      { check: string; what: string; detail: string; at: string[] }
    >();
    for (const f of findings) {
      const k = `${f.check}|${f.what}`;
      const g = grouped.get(k) ?? { check: f.check, what: f.what, detail: f.detail, at: [] };
      g.at.push(f.at);
      grouped.set(k, g);
    }
    const all = [...grouped.values()];
    writeFileSync(
      path.join(OUT, `${c.name}.json`),
      JSON.stringify({ route: c.path, as: c.as, findings: all }, null, 1),
    );
    const failing = all
      .filter((g) => g.check !== "truncated")
      .map((g) => `${g.check}: ${g.what} — ${g.detail} @ ${g.at.join(", ")}`);
    expect(failing, `${c.path} as ${c.as}`).toEqual([]);
  });

/**
 * Menus and confirm dialogs that open on a tap: they fit and scroll on a small phone. `confirms`
 * says whether the page must have at least one confirm dialog (not the phone menu), so a case
 * can't pass by opening nothing.
 */
const DIALOG_CASES: Array<Case & { confirms: boolean }> = [
  { name: "menu-home", path: "/home", as: "maya", confirms: false },
  { name: "dialogs-family", path: "/family", as: "long", confirms: true },
  { name: "dialogs-connections", path: "/connections", as: "long", confirms: true },
  // Remove, inside a login's drawer.
  { name: "dialogs-vault", path: `/vault?item=${SLS_ITEM}`, as: "maya", confirms: true },
  // No confirm without an automation the person added (the seed has only managed ones).
  { name: "dialogs-automations", path: "/automations", as: "maya", confirms: false },
  { name: "dialogs-settings", path: "/settings", as: "maya", confirms: false },
];
for (const c of DIALOG_CASES)
  test(`${c.name}: every dialog that opens fits and scrolls on small screens`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(180_000);
    const failing: string[] = [];
    let menus = 0;
    let confirms = 0;
    for (const v of [
      { w: 320, h: 568 },
      { w: 844, h: 390, label: "landscape" },
      { w: 1280, h: 600, label: "short" },
    ] as Viewport[]) {
      const touch = v.w < 1100;
      const context = await contextFor(browser, baseURL ?? "", c, v, touch);
      const page = await context.newPage();
      await page.goto(url(c.path), { waitUntil: "networkidle" });
      // With a drawer open (from the URL), only its own triggers can be reached.
      const scope = (await page.locator("dialog[open]").count())
        ? page.locator("dialog[open]")
        : page.locator("body");
      const triggers = scope.locator("[aria-haspopup=dialog]:visible");
      const n = await triggers.count();
      for (let i = 0; i < n; i++) {
        const t = triggers.nth(i);
        if (!(await t.isVisible())) continue;
        const name = ((await t.getAttribute("aria-label")) ?? (await t.innerText())).trim();
        await t.scrollIntoViewIfNeeded();
        await t.click();
        await settle(page);
        if (!(await page.locator("dialog[open]").count())) continue;
        if (await page.locator("dialog.otie-menu[open]").count()) menus++;
        else confirms++;
        for (const f of await page.evaluate(audit, { w: v.w, h: v.h, touch }))
          if (f.check !== "truncated")
            failing.push(`${vpName(v)} "${name}": ${f.check}: ${f.what} — ${f.detail}`);
        await page.keyboard.press("Escape");
        await settle(page);
      }
      await context.close();
    }
    // Behind an open drawer the phone menu is out of reach, as it should be.
    if (!c.path.includes("?item="))
      expect(menus, "the phone menu opened on the phone sizes").toBeGreaterThan(0);
    if (c.confirms) expect(confirms, "at least one confirm dialog opened").toBeGreaterThan(0);
    expect(failing).toEqual([]);
  });
