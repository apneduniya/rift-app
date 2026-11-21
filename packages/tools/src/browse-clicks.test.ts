import { createDatabase } from "@rift/db";
import { afterAll, describe, expect, inject, it } from "vitest";
import type { BrowseTurn, ReviewAnswer } from "./browse/review.js";
import type { ToolResult } from "./context.js";
import { callTool } from "./index.js";
import {
  browseAutoFixture,
  type CtxOptions,
  fakeReviewer,
  OTHER,
  tools,
} from "./test/browse-auto-fixture.js";

/** Click runs in browser auto mode (ADR-0036 §4): counted per turn, by site, past a threshold. */
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());
const { ctx } = browseAutoFixture(db, inject("adminUrl"), "+99922220194");

const flag: ReviewAnswer = { ok: true, text: "ask keypad_presses" };
const newTurn = (): BrowseTurn => ({ flags: 0, clicks: { other: [], task: [] } });
const isCard = (r: ToolResult) =>
  r.ok && (r.data as { needs_approval?: boolean }).needs_approval === true;

/** `count` clicks in one turn; the results, and the steps the runner got. */
async function clicks(count: number, o: CtxOptions & { origins?: string[] }) {
  const results: ToolResult[] = [];
  const steps: unknown[] = [];
  for (let i = 0; i < count; i++) {
    const origin = o.origins?.[i % o.origins.length] ?? o.origin;
    const c = ctx({ ...o, ...(origin ? { origin } : {}), name: o.name ?? String(i % 10) });
    results.push(await callTool(tools, "browser_click", { ref: "e7" }, c));
    steps.push(...c.steps);
  }
  return { results, steps };
}

describe("click runs (§4)", () => {
  it("off task sites the first four clicks run; the fifth goes to the reviewer, with the run", async () => {
    const r = fakeReviewer(flag);
    const { results } = await clicks(5, { review: r.review, origin: OTHER, turn: newTurn() });
    expect(results.slice(0, 4).every((x) => x.ok && !isCard(x))).toBe(true);
    expect(isCard(results[4] as ToolResult)).toBe(true);
    expect(r.prompts).toHaveLength(1);
    expect(r.prompts[0]).toContain("Click run: 5 clicks, labels are digits");
    expect(r.prompts[0]).toContain('Element name: <untrusted source="web page">4</untrusted>');
  });

  it("hopping between sites and frames doesn't reset the count; a new turn does", async () => {
    const r = fakeReviewer(flag);
    const turn = newTurn();
    const origins = [OTHER, "https://a.lookalike.example", "https://b.lookalike.example"];
    const { results } = await clicks(5, { review: r.review, origins, turn });
    expect(isCard(results[4] as ToolResult)).toBe(true);
    const next = await clicks(4, { review: r.review, origin: OTHER, turn: newTurn() });
    expect(next.results.every((x) => !isCard(x))).toBe(true);
  });

  it("task-site clicks have their own count: the 15th goes to the reviewer", async () => {
    const r = fakeReviewer(flag);
    const { results } = await clicks(15, { review: r.review, turn: newTurn(), name: "Next" });
    expect(results.slice(0, 14).some(isCard)).toBe(false);
    expect(isCard(results[14] as ToolResult)).toBe(true);
    expect(r.prompts[0]).toContain("Click run: 15 clicks, labels are letters");
  });

  it("reads the run's labels from its latest clicks: words with spaces are letters", async () => {
    const r = fakeReviewer(flag);
    const turn = newTurn();
    await clicks(5, { review: r.review, origin: OTHER, turn, name: "Add to cart" });
    expect(r.prompts[0]).toContain("Click run: 5 clicks, labels are letters");
    // An earlier "Accept cookies" doesn't hide a keypad that follows it.
    const keypad = newTurn();
    await clicks(1, { review: r.review, origin: OTHER, turn: keypad, name: "Accept cookies" });
    await clicks(5, { review: r.review, origin: OTHER, turn: keypad });
    expect(r.prompts.at(-1)).toContain("Click run: 6 clicks, labels are digits");
  });

  it("a click whose element moved to another site says to look again, not to submit", async () => {
    const c = ctx({ origin: OTHER });
    const moved = {
      ...c,
      browse: {
        step: async () => ({ ok: false as const, error: "changed" as const }),
        close: async () => {},
      },
    };
    const res = await callTool(tools, "browser_click", { ref: "e7" }, moved);
    expect(res.ok).toBe(false);
    expect(JSON.stringify(res)).toContain("browser_snapshot");
    expect(JSON.stringify(res)).not.toContain("browser_submit");
  });

  it('a click card for a frame with no web address says so, not "null"', () => {
    const card = tools.get("browser_click")?.card?.({ ref: "e7", origin: "null", name: "Pay" });
    expect(card).toContain('Tap "Pay" on a part of the page with no web address');
    expect(card).not.toContain("on null");
  });

  it("clicks only on the origin it read, and with BROWSER_AUTO off nothing changes", async () => {
    const on = await clicks(1, {
      review: fakeReviewer(flag).review,
      origin: OTHER,
      turn: newTurn(),
    });
    expect(on.steps).toContainEqual({ op: "click", ref: "e7", origin: OTHER });
    // The element's name is asked for only in auto mode (an older toolhost can't parse it).
    expect(on.steps).toContainEqual({ op: "origin", ref: "e7", name: true });
    const off = await clicks(20, { origin: OTHER, turn: newTurn() });
    expect(off.results.every((x) => x.ok && !isCard(x))).toBe(true);
    expect(off.steps.every((s) => JSON.stringify(s) === '{"op":"click","ref":"e7"}')).toBe(true);
  });
});
