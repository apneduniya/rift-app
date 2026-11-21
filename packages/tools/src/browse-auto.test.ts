import { createDatabase, schema, withUser } from "@rift/db";
import { eq } from "drizzle-orm";
import type { BrowseStep } from "@rift/vault";
import { afterAll, describe, expect, inject, it } from "vitest";
import type { BrowseTurn, ReviewAnswer } from "./browse/review.js";
import type { ToolContext, ToolResult } from "./context.js";
import { callTool } from "./index.js";
import { browseAutoFixture, fakeReviewer, OTHER, tools } from "./test/browse-auto-fixture.js";
import { urlKey } from "./tools/web.js";

/** Browser auto mode's hard rules and task sites at work in `callTool` (ADR-0036 §2–§4). */
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());
const { ctx } = browseAutoFixture(db, inject("adminUrl"), "+99922220193");

const allow: ReviewAnswer = { ok: true, text: "allow needed_for_request" };
const flag: ReviewAnswer = { ok: true, text: "ask unexpected_site" };
const isCard = (r: ToolResult) =>
  r.ok && (r.data as { needs_approval?: boolean }).needs_approval === true;
const type = (c: ToolContext, text: string) =>
  callTool(tools, "browser_type", { ref: "e3", text }, c);
const pick = (c: ToolContext, option: string) =>
  callTool(tools, "browser_select", { ref: "e4", option }, c);
/** The text of the card this turn queued. */
const cardText = async (c: ToolContext) => {
  const rows = await withUser(c.db, c.claims.userId, (tx) =>
    tx
      .select({ preview: schema.approvalRequests.preview })
      .from(schema.approvalRequests)
      .where(eq(schema.approvalRequests.turnId, c.claims.turnId)),
  );
  return (rows[0]?.preview as { card?: string } | undefined)?.card ?? "";
};
const ran = (c: { steps: BrowseStep[] }) =>
  c.steps.some((s) => s.op === "type" || s.op === "select");

describe("browser auto mode in callTool", () => {
  it("own words run without review on a task site; elsewhere they go to the reviewer", async () => {
    const r = fakeReviewer(flag);
    const named = ctx({ review: r.review });
    expect((await type(named, "Nisha")).ok).toBe(true);
    expect(ran(named)).toBe(true);
    expect(r.prompts).toEqual([]);
    const other = ctx({ review: r.review, origin: OTHER });
    expect(isCard(await type(other, "Nisha"))).toBe(true);
    // Her own words: the card doesn't say they came from someone else.
    expect(await cardText(other)).not.toContain("You didn't write it");
    expect(r.prompts[0]).toContain("The site is a task site the person named: no");
  });

  it("a pick off a task site is reviewed if the person said it; a page's option asks at once", async () => {
    const r = fakeReviewer(flag);
    const said = ctx({ review: r.review, origin: OTHER, said: "2 children, saturday" });
    expect(isCard(await pick(said, "2 children"))).toBe(true); // the reviewer's ask
    expect(r.prompts).toHaveLength(1);
    expect(r.prompts[0]).toContain('Text Otie would type or pick: "2 children"');
    // An option the person never said is the page's: a card with no model call.
    expect(isCard(await pick(ctx({ review: r.review, origin: OTHER }), "Gold plan"))).toBe(true);
    expect(r.prompts).toHaveLength(1);
  });

  it("a confirmed fact the person gave is reviewed with its text shown as memory", async () => {
    const r = fakeReviewer(allow);
    const c = ctx({ review: r.review });
    await type(c, "Greenwood Primary");
    expect(ran(c)).toBe(true);
    expect(r.prompts[0]).toContain('Text Otie would type or pick: "Greenwood Primary"');
    expect(r.prompts[0]).toContain("Where code found it: memory (confirmed, person-given)");
  });

  it("a confirmed fact picked on a task site is reviewed too", async () => {
    const r = fakeReviewer(allow);
    const c = ctx({ review: r.review });
    await pick(c, "Greenwood Primary");
    expect(ran(c)).toBe(true);
    expect(r.prompts).toHaveLength(1);
    expect(r.prompts[0]).toContain("Where code found it: memory (confirmed, person-given)");
  });

  it("a sensitive fact asks even when the person typed it themselves on a task site", async () => {
    const r = fakeReviewer(allow);
    const said = "fill in asthma on splashy.example";
    for (const step of [type, pick]) {
      const c = ctx({ review: r.review, said });
      expect(isCard(await step(c, "asthma"))).toBe(true);
      expect(ran(c)).toBe(false);
    }
    expect(r.prompts).toEqual([]);
  });

  it("hard rules ask without a review: a guessed or tainted fact, a card number, a leaky link", async () => {
    const r = fakeReviewer(allow);
    for (const text of ["Dolphins swim squad", "Coach Benedict"]) {
      const c = ctx({ review: r.review });
      expect(isCard(await type(c, text))).toBe(true);
      expect(ran(c)).toBe(false);
    }
    const card = ctx({ review: r.review, said: "my card is 4111 1111 1111 1111" });
    expect(isCard(await type(card, "4111 1111 1111 1111"))).toBe(true); // own words, task site
    expect(await cardText(card)).not.toContain("You didn't write it");
    const steered = ctx({ review: r.review, said: "find a swim school" });
    const open = { url: `${OTHER}/?child=Aarav` };
    expect(isCard(await callTool(tools, "browser_open", open, steered))).toBe(true);
    expect(await cardText(steered)).toContain("not from you"); // a steered link still says so
    expect(r.prompts).toEqual([]);
  });

  it("a steered search carrying a memory value asks without a review (§2 rule 3)", async () => {
    const r = fakeReviewer(allow);
    for (const text of ["Greenwood Primary", "schools near Aarav"]) {
      const c = ctx({ review: r.review, said: "find a swim school" });
      const search = { ref: "e3", text, enter: true };
      expect(isCard(await callTool(tools, "browser_type", search, c))).toBe(true);
      expect(ran(c)).toBe(false);
    }
    expect(r.prompts).toEqual([]);
  });

  it("a page's own option asks on a task site too, with no review", async () => {
    const r = fakeReviewer(allow);
    const c = ctx({ review: r.review });
    expect(isCard(await pick(c, "Gold plan"))).toBe(true);
    expect(ran(c)).toBe(false);
    expect(r.prompts).toEqual([]);
  });

  it("a card for a search result's link still says the link isn't the person's", async () => {
    const turn: BrowseTurn = { flags: 2, clicks: { other: [], task: [] } };
    const url = `${OTHER}/classes`;
    const key = urlKey(url) ?? "";
    const c = {
      ...ctx({ review: fakeReviewer(allow).review, turn }),
      searchedUrls: new Set([key]),
    };
    expect(isCard(await callTool(tools, "browser_open", { url }, c))).toBe(true);
    expect(await cardText(c)).toContain("not from you");
  });

  it("parallel reviews can't run a step once the turn has two flags", async () => {
    const turn: BrowseTurn = { flags: 0, clicks: { other: [], task: [] } };
    let n = 0;
    let all!: () => void;
    const inReview = new Promise<void>((r) => (all = r));
    // All three are in review at once; two flags come back, then the third allows.
    const review = async (): Promise<ReviewAnswer> => {
      const i = n++;
      if (n === 3) all();
      await inReview;
      if (i < 2) return flag;
      await new Promise((r) => setTimeout(r, 50));
      return allow;
    };
    const cs = [0, 1, 2].map(() => ctx({ review, origin: OTHER, turn }));
    const results = await Promise.all(cs.map((c) => type(c, "Nisha")));
    expect(n).toBe(3);
    expect(turn.flags).toBe(2);
    expect(results.every(isCard)).toBe(true);
    expect(cs.some(ran)).toBe(false);
  });

  it("if the person's role can't be read, the step asks", async () => {
    const r = fakeReviewer(allow);
    const c = ctx({ review: r.review, said: "my card is 4111 1111 1111 1111" });
    let failed = false;
    // Fail only the role lookup: the first query on household members.
    const broken = new Proxy(c.db, {
      get(target, key, recv) {
        if (key !== "transaction") return Reflect.get(target, key, recv);
        return (fn: (tx: unknown) => Promise<unknown>, ...rest: unknown[]) =>
          target.transaction(
            (tx) =>
              fn(
                new Proxy(tx, {
                  get(t, k, rr) {
                    if (k !== "select") return Reflect.get(t, k, rr);
                    return (...a: unknown[]) => {
                      const q = (t.select as (...x: unknown[]) => unknown)(...a) as {
                        from: (tbl: unknown) => unknown;
                      };
                      return new Proxy(q, {
                        get(qq, kk, r3) {
                          if (kk !== "from") return Reflect.get(qq, kk, r3);
                          return (tbl: unknown) => {
                            if (!failed && tbl === schema.householdMembers) {
                              failed = true;
                              throw new Error("lookup failed");
                            }
                            return qq.from(tbl);
                          };
                        },
                      });
                    };
                  },
                }),
              ),
            ...(rest as []),
          );
      },
    });
    expect(isCard(await type({ ...c, db: broken }, "4111 1111 1111 1111"))).toBe(true);
    expect(failed).toBe(true);
    expect(ran(c)).toBe(false);
  });

  it("after two reviewer flags in a turn, every browser step asks, even one that would run", async () => {
    const turn: BrowseTurn = { flags: 0, clicks: { other: [], task: [] } };
    const r = fakeReviewer(flag);
    for (let i = 0; i < 2; i++) await type(ctx({ review: r.review, origin: OTHER, turn }), "Nisha");
    expect(turn.flags).toBe(2);
    expect(isCard(await type(ctx({ review: r.review, turn }), "Nisha"))).toBe(true);
    expect(r.prompts).toHaveLength(2);
  });

  it("with BROWSER_AUTO off nothing changes: no new cards anywhere", async () => {
    const typed = ctx({ origin: OTHER });
    expect((await type(typed, "Nisha")).ok).toBe(true);
    const picked = ctx({ origin: OTHER });
    expect((await pick(picked, "2 children")).ok).toBe(true);
    const card = ctx({ said: "my card is 4111 1111 1111 1111" });
    expect((await type(card, "4111 1111 1111 1111")).ok).toBe(true);
    expect(ran(typed) && ran(picked) && ran(card)).toBe(true);
  });
});
