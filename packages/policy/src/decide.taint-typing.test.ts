import { describe, expect, it } from "vitest";
import { decide } from "./decide.js";
import { args, ctx, descriptorFor, grant } from "./test/fixtures.js";

/** #41: in a tainted run, typing into a page what the person didn't write this turn asks first. */
const web = descriptorFor("web.read");
const tainted = { taint: { tainted: true, typedSlotsOnly: false } };

describe("typing into an open page in a tainted run (#41)", () => {
  it("text the person didn't write asks, with nothing to offer", () => {
    const d = decide(web, args("web.read"), ctx({ ...tainted, typedGrounded: false }));
    expect(d).toMatchObject({ outcome: "ask", reason: "tainted_typing", offer: [] });
  });

  it("text in the person's own words this turn types at once", () => {
    const d = decide(web, args("web.read"), ctx({ ...tainted, typedGrounded: true }));
    expect(d.outcome).toBe("auto");
  });

  it("a clean run types at once, as before", () => {
    expect(decide(web, args("web.read"), ctx({ typedGrounded: false })).outcome).toBe("auto");
  });

  it("the person's yes to that exact action types it once", () => {
    const once = grant({ capability: "web.read", kind: "once", actionHash: "h1" });
    const d = decide(
      web,
      args("web.read"),
      ctx({ ...tainted, typedGrounded: false, actionHash: "h1", grants: [once] }),
    );
    expect(d).toMatchObject({ outcome: "auto", reason: "approved_once" });
  });
});
