import { describe, expect, it } from "vitest";
import { decide } from "./decide.js";
import { DAY } from "./grants.js";
import { MS_TAN, SITE, STRANGER, args, ctx, descriptorFor, grant } from "./test/fixtures.js";

const email = descriptorFor("email.send");
const tanGrant = grant({
  capability: "email.send",
  kind: "recipient",
  target: { recipients: [MS_TAN] },
});

describe("email: dictated send (§1)", () => {
  it("dictated to a known recipient, untainted: auto with the undo-send delay", () => {
    const d = decide(email, args("email.send"), ctx({ dictated: true }));
    expect(d).toMatchObject({
      outcome: "auto_notify",
      reason: "dictated_send",
      reviewRequired: true,
    });
  });

  it("dictated to a new recipient still asks, with no grant offered", () => {
    const d = decide(email, args("email.send"), ctx({ dictated: true, newRecipient: true }));
    expect(d).toMatchObject({ outcome: "ask", reason: "new_recipient", offer: [] });
  });

  it("dictated in a tainted turn is not dictated", () => {
    const d = decide(
      email,
      args("email.send"),
      ctx({ dictated: true, taint: { tainted: true, typedSlotsOnly: false } }),
    );
    expect(d).toMatchObject({ outcome: "ask", reason: "tainted" });
  });

  it("dictated from an unverified identity (email claiming to be the user) is denied", () => {
    const d = decide(
      email,
      args("email.send"),
      ctx({ dictated: true, actor: { tier: "owner", verified: false } }),
    );
    expect(d).toMatchObject({ outcome: "deny", reason: "tier_denied" });
  });

  it("dictated inside a group turn gets a card", () => {
    const d = decide(
      email,
      args("email.send"),
      ctx({ dictated: true, group: { presentTiers: ["owner"], replyingToMention: true } }),
    );
    expect(d.outcome).toBe("ask");
  });

  it("composed by Rift asks each time unless a grant covers it", () => {
    expect(decide(email, args("email.send"), ctx()).reason).toBe("ask_each");
    const d = decide(email, args("email.send"), ctx({ grants: [tanGrant] }));
    expect(d).toMatchObject({ outcome: "auto_notify", reason: "grant", grantId: tanGrant.id });
  });
});

describe("email: new recipients always ask (§4)", () => {
  it("a missing new-recipient flag is treated as new", () => {
    const c = ctx({ grants: [tanGrant] });
    delete c.newRecipient;
    expect(decide(email, args("email.send"), c).reason).toBe("new_recipient");
  });

  it("a domain grant does not cover a new address at that domain", () => {
    const domain = grant({
      capability: "email.send",
      kind: "domain",
      target: { domain: "school.example.com" },
    });
    const d = decide(email, args("email.send"), ctx({ newRecipient: true, grants: [domain] }));
    expect(d.reason).toBe("new_recipient");
  });

  it("a once approval of the exact action does send to a new recipient", () => {
    const once = grant({ capability: "email.send", kind: "once", actionHash: "h1" });
    const d = decide(
      email,
      args("email.send"),
      ctx({ newRecipient: true, actionHash: "h1", grants: [once] }),
    );
    expect(d).toMatchObject({ outcome: "auto", reason: "approved_once", grantId: once.id });
  });
});

describe("grants (§2): matching keys on capability + scope", () => {
  it("one grant covers two tools with the same capability (no tool names)", () => {
    const gmail = { ...descriptorFor("email.send") };
    const outlook = { ...descriptorFor("email.send"), undo: { kind: "none" as const } };
    for (const tool of [gmail, outlook]) {
      expect(decide(tool, args("email.send"), ctx({ grants: [tanGrant] })).reason).toBe("grant");
    }
  });

  it.each([
    ["another recipient", { recipients: [STRANGER] }],
    ["an extra recipient", { recipients: [MS_TAN, STRANGER] }],
    ["another account", { account: "other@example.com" }],
  ])("does not cover %s", (_name, scope) => {
    const d = decide(email, args("email.send", scope), ctx({ grants: [tanGrant] }));
    expect(d.reason).toBe("ask_each");
  });

  it("does not apply when expired, revoked or used up", () => {
    for (const g of [
      { ...tanGrant, expiresAt: ctx().now },
      { ...tanGrant, revoked: true },
      { ...tanGrant, maxUses: 2, uses: 2 },
      { ...tanGrant, createdAt: ctx().now - 91 * DAY, expiresAt: null },
    ]) {
      expect(decide(email, args("email.send"), ctx({ grants: [g] })).reason).toBe("ask_each");
    }
  });

  it("content bounds: attachments and recipient count", () => {
    const bounded = { ...tanGrant, contentBounds: { noAttachments: true, maxRecipients: 1 } };
    expect(
      decide(email, args("email.send", { attachments: 1 }), ctx({ grants: [bounded] })).reason,
    ).toBe("ask_each");
    expect(decide(email, args("email.send"), ctx({ grants: [bounded] })).reason).toBe("grant");
  });

  it("this-chat grant only applies in that chat", () => {
    const chat = grant({
      capability: "email.send",
      kind: "chat",
      chatId: "chat-1",
      target: { recipients: [MS_TAN] },
    });
    expect(decide(email, args("email.send"), ctx({ grants: [chat] })).reason).toBe("grant");
    const other = ctx({ grants: [chat], run: { kind: "interactive", chatId: "chat-2" } });
    expect(decide(email, args("email.send"), other).reason).toBe("ask_each");
  });

  it("a grant stored for a class without standing grants is ignored", () => {
    const submit = descriptorFor("browser.submit");
    const g = grant({ capability: "browser.submit", kind: "site", target: { site: SITE } });
    expect(decide(submit, args("browser.submit"), ctx({ grants: [g] })).reason).toBe("ask_each");
  });

  it("a once grant on a never class still denies", () => {
    const g = grant({ capability: "payment", kind: "once", actionHash: "h1" });
    const d = decide(
      descriptorFor("payment"),
      args("payment"),
      ctx({ actionHash: "h1", grants: [g] }),
    );
    expect(d).toMatchObject({ outcome: "deny", reason: "never_in_v1" });
  });

  it("per-site grant covers vault use on that exact origin only", () => {
    const vault = descriptorFor("vault.use");
    const g = grant({
      capability: "vault.use",
      kind: "site",
      target: { site: SITE },
      account: undefined,
    });
    expect(
      decide(vault, { scope: { site: `${SITE}/login?x=1` } }, ctx({ grants: [g] })).reason,
    ).toBe("grant");
    expect(
      decide(
        vault,
        { scope: { site: "https://portal.school.example.com.evil.test" } },
        ctx({ grants: [g] }),
      ).reason,
    ).toBe("ask_first");
  });
});

describe("taint (§4)", () => {
  const tainted = { tainted: true, typedSlotsOnly: false };

  it("standing grants for outward tools do not apply", () => {
    const d = decide(email, args("email.send"), ctx({ taint: tainted, grants: [tanGrant] }));
    expect(d).toMatchObject({ outcome: "ask", reason: "tainted", offer: [] });
  });

  it("typed slots do not rescue an interactive run", () => {
    const d = decide(
      email,
      args("email.send"),
      ctx({ taint: { tainted: true, typedSlotsOnly: true }, grants: [tanGrant] }),
    );
    expect(d.reason).toBe("tainted");
  });

  it("reads and internal writes are unaffected", () => {
    expect(
      decide(descriptorFor("note.write"), args("note.write"), ctx({ taint: tainted })).outcome,
    ).toBe("auto");
    expect(
      decide(
        descriptorFor("calendar.write_own"),
        args("calendar.write_own"),
        ctx({ taint: tainted }),
      ).outcome,
    ).toBe("auto_notify");
  });
});

describe("fail closed", () => {
  it("a used once approval does not send again", () => {
    const once = grant({ capability: "email.send", kind: "once", actionHash: "h1", uses: 1 });
    const d = decide(email, args("email.send"), ctx({ actionHash: "h1", grants: [once] }));
    expect(d.reason).toBe("ask_each");
  });

  it("a time-window grant stored without an end does not apply", () => {
    const g = grant({
      capability: "email.send",
      kind: "time_window",
      expiresAt: null,
      target: { recipients: [MS_TAN] },
    });
    expect(decide(email, args("email.send"), ctx({ grants: [g] })).reason).toBe("ask_each");
  });

  it("an invalid scope in an automation is skipped and listed as needs-OK", () => {
    const d = decide(
      email,
      args("email.send", { recipients: [] }),
      ctx({
        run: {
          kind: "automation",
          mode: "do_it",
          routineId: "r",
          routineVersion: 1,
          manifest: [],
          preview: false,
        },
      }),
    );
    expect(d).toMatchObject({
      outcome: "deny",
      reason: "scope_invalid",
      needsOk: true,
      unattended: true,
    });
  });

  it("denies when the scope extractor throws", () => {
    const bad = {
      ...email,
      scope: () => {
        throw new Error("boom");
      },
    };
    expect(decide(bad, args("email.send"), ctx()).reason).toBe("scope_invalid");
  });

  it("denies a recipient-keyed capability with no recipients", () => {
    expect(
      decide(email, args("email.send", { recipients: [] }), ctx({ grants: [tanGrant] })).reason,
    ).toBe("scope_invalid");
  });

  it("denies an invalid descriptor or context", () => {
    expect(
      decide({ ...email, capability: "teleport" as never }, args("email.send"), ctx()).outcome,
    ).toBe("deny");
    expect(decide(email, args("email.send"), { ...ctx(), now: "soon" as never }).outcome).toBe(
      "deny",
    );
  });

  it("denies an unparseable site", () => {
    expect(decide(descriptorFor("vault.use"), { scope: { site: "not a url" } }, ctx()).reason).toBe(
      "scope_invalid",
    );
  });
});
