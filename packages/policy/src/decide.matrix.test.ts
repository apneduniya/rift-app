import { describe, expect, it } from "vitest";
import { CAPABILITIES, type Capability } from "./capabilities.js";
import { decide } from "./decide.js";
import type { Outcome, ReasonCode } from "./decision.js";
import { args, ctx, descriptorFor, grant } from "./test/fixtures.js";

/** §1 default matrix, for the verified user in an interactive, untainted turn with no grants. */
const MATRIX: readonly (readonly [Capability, Outcome, ReasonCode, readonly string[]])[] = [
  ["mail.read", "auto", "default_auto", []],
  ["calendar.read", "auto", "default_auto", []],
  ["memory.read", "auto", "default_auto", []],
  ["web.read", "auto", "default_auto", []],
  ["apps.read", "auto", "default_auto", []],
  ["memory.write", "auto", "default_auto", []],
  ["note.write", "auto", "default_auto", []],
  ["list.write", "auto", "default_auto", []],
  ["reminder.self", "auto", "default_auto", []],
  ["draft.write", "auto", "default_auto", []],
  ["message.self", "auto", "default_auto", []],
  ["calendar.write_own", "auto_notify", "default_auto_notify", []],
  ["calendar.delete_own", "ask", "ask_each", []],
  ["calendar.write_family", "ask", "family_calendar_not_enabled", ["calendar"]],
  [
    "calendar.invite",
    "ask",
    "ask_first",
    ["chat", "task", "recipient", "time_window", "household"],
  ],
  ["email.send", "ask", "ask_each", ["chat", "task", "recipient", "time_window", "domain"]],
  ["whatsapp.send", "ask", "ask_first", ["chat", "task", "recipient", "time_window"]],
  ["vault.use", "ask", "ask_first", ["chat", "task", "site"]],
  ["booking.create", "ask", "ask_first", ["chat", "task", "site"]],
  ["browser.submit", "ask", "ask_each", []],
  ["apps.write", "ask", "ask_each", []],
  ["apps.send", "ask", "ask_first", ["chat", "task", "recipient", "time_window"]],
  ["payment", "deny", "never_in_v1", []],
  ["external.delete", "deny", "never_in_v1", []],
  ["account.change", "deny", "never_in_v1", []],
  ["policy.change", "deny", "never_in_v1", []],
];

describe("§1 default matrix", () => {
  it("covers every capability except group.post (tested with a group turn below)", () => {
    expect(MATRIX.map(([c]) => c).toSorted()).toEqual(
      CAPABILITIES.filter((c) => c !== "group.post").toSorted(),
    );
  });

  it.each(MATRIX)("%s → %s (%s), offers %j", (capability, outcome, reason, offer) => {
    const d = decide(descriptorFor(capability), args(capability), ctx());
    expect(d).toMatchObject({ outcome, reason, offer, needsOk: false, unattended: false });
  });

  it("group post: ask each, asked in private, no standing grant offered on the card", () => {
    const d = decide(
      descriptorFor("group.post"),
      args("group.post"),
      ctx({ group: { presentTiers: ["owner"], replyingToMention: true } }),
    );
    expect(d).toMatchObject({ outcome: "ask", reason: "ask_each", offer: [] });
  });

  it("group post: never proactive", () => {
    expect(decide(descriptorFor("group.post"), args("group.post"), ctx()).reason).toBe(
      "group_never_proactive",
    );
    const notMentioned = ctx({ group: { presentTiers: ["owner"], replyingToMention: false } });
    expect(decide(descriptorFor("group.post"), args("group.post"), notMentioned).outcome).toBe(
      "deny",
    );
  });

  it("family calendar: auto+notify once the user enables it (calendar grant)", () => {
    const enabled = grant({
      capability: "calendar.write_family",
      kind: "calendar",
      target: { calendar: "cal-family" },
      expiresAt: null,
    });
    const d = decide(
      descriptorFor("calendar.write_family"),
      { scope: { calendar: "cal-family" } },
      ctx({ grants: [enabled] }),
    );
    expect(d).toMatchObject({ outcome: "auto_notify", reason: "grant", grantId: enabled.id });
  });

  it("WhatsApp to anyone who has not messaged Rift: never", () => {
    const d = decide(
      descriptorFor("whatsapp.send"),
      args("whatsapp.send"),
      ctx({ recipientsHaveMessagedRift: false }),
    );
    expect(d).toMatchObject({ outcome: "deny", reason: "whatsapp_first_contact" });
  });

  it("WhatsApp: a missing first-contact flag is treated as first contact", () => {
    const c = ctx();
    delete c.recipientsHaveMessagedRift;
    expect(decide(descriptorFor("whatsapp.send"), args("whatsapp.send"), c).outcome).toBe("deny");
  });

  it("requires auto-review before every outward action that would run", () => {
    const d = decide(
      descriptorFor("calendar.write_family"),
      args("calendar.write_family"),
      ctx({
        grants: [
          grant({
            capability: "calendar.write_family",
            kind: "calendar",
            target: { calendar: "cal-family" },
          }),
        ],
      }),
    );
    expect(d.reviewRequired).toBe(true);
    expect(decide(descriptorFor("note.write"), args("note.write"), ctx()).reviewRequired).toBe(
      false,
    );
  });
});
