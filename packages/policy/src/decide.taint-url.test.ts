import { describe, expect, it } from "vitest";
import { decide } from "./decide.js";
import { args, ctx, descriptorFor, grant } from "./test/fixtures.js";

/** OT-009: in a tainted run, opening a URL the person didn't give asks first. */
const web = descriptorFor("web.read");
const tainted = { taint: { tainted: true, typedSlotsOnly: false } };

describe("opening a link in a tainted run (OT-009)", () => {
  it("a URL from outside content asks, with nothing to offer", () => {
    const d = decide(web, args("web.read"), ctx({ ...tainted, urlGrounded: false }));
    expect(d).toMatchObject({ outcome: "ask", reason: "tainted_url", offer: [] });
  });

  it("a URL from the person's message or this turn's search reads at once", () => {
    const d = decide(web, args("web.read"), ctx({ ...tainted, urlGrounded: true }));
    expect(d.outcome).toBe("auto");
  });

  it("a clean run reads any URL at once, as before", () => {
    const d = decide(web, args("web.read"), ctx({ urlGrounded: false }));
    expect(d.outcome).toBe("auto");
  });

  it("a read that opens no URL is unchanged by taint", () => {
    expect(decide(web, args("web.read"), ctx(tainted)).outcome).toBe("auto");
  });

  it("the person's yes to that exact action opens it once", () => {
    const once = grant({ capability: "web.read", kind: "once", actionHash: "h1" });
    const d = decide(
      web,
      args("web.read"),
      ctx({ ...tainted, urlGrounded: false, actionHash: "h1", grants: [once] }),
    );
    expect(d).toMatchObject({ outcome: "auto", reason: "approved_once" });
  });

  it("an unattended run doesn't open it: drafted for the person's OK", () => {
    const d = decide(
      web,
      args("web.read"),
      ctx({
        ...tainted,
        urlGrounded: false,
        run: {
          kind: "automation",
          mode: "do_it",
          routineId: "r1",
          routineVersion: 1,
          manifest: [],
          preview: false,
        },
      }),
    );
    expect(d.outcome).not.toBe("auto");
    expect(d.outcome).not.toBe("auto_notify");
  });
});
