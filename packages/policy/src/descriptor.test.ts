import { describe, expect, it } from "vitest";
import { decide } from "./decide.js";
import {
  PolicyDescriptorError,
  defineTool,
  unmappedThirdPartyDescriptor,
  type PolicyDescriptor,
} from "./descriptor.js";
import { args, automation, ctx, descriptorFor, entry, grant } from "./test/fixtures.js";
import { tightenWithVendorHints } from "./vendor-hints.js";

const tool = (policy: unknown) => ({ name: "gmail_send", description: "Send an email", policy });

describe("defineTool: no descriptor, no tool (§0 rule 1)", () => {
  it("accepts a valid descriptor", () => {
    expect(defineTool(tool(descriptorFor("email.send")) as never)).toMatchObject({
      name: "gmail_send",
    });
  });

  it.each([
    ["missing", undefined],
    ["unknown capability", { ...descriptorFor("email.send"), capability: "email.blast" }],
    ["no scope extractor", { ...descriptorFor("email.send"), scope: "recipients" }],
    ["effect looser than the capability", { ...descriptorFor("email.send"), effect: "internal" }],
    ["outward without idempotency", { ...descriptorFor("email.send"), idempotency: "none" }],
    ["just_tell_me on a write", { ...descriptorFor("note.write"), modes: ["just_tell_me"] }],
    ["unknown field", { ...descriptorFor("mail.read"), toolName: "gmail_send" }],
  ])("refuses a tool whose descriptor is %s", (_why, policy) => {
    expect(() => defineTool(tool(policy) as never)).toThrow(PolicyDescriptorError);
  });
});

describe("unmapped third-party tools (§0 rule 3)", () => {
  const d = unmappedThirdPartyDescriptor();

  it("default to apps.write · outward · ask each · untrusted output", () => {
    expect(d).toMatchObject({
      capability: "apps.write",
      effect: "outward",
      untrustedOutput: true,
      askEach: true,
    });
    expect(() => defineTool({ name: "x", description: "x", policy: d })).not.toThrow();
  });

  it("ask each time, with no standing grant offered or honoured", () => {
    const g = grant({
      capability: "apps.write",
      kind: "recipient",
      target: { recipients: ["a@example.com"] },
    });
    expect(decide(d, {}, ctx({ grants: [g] }))).toMatchObject({ outcome: "ask", offer: [] });
  });

  it("never run unattended", () => {
    expect(decide(d, {}, ctx({ run: automation("do_it", [entry("apps.write")]) })).outcome).toBe(
      "deny",
    );
  });

  it("reveal private data only to the user", () => {
    expect(decide(d, {}, ctx({ actor: { tier: "household_adult", verified: true } })).outcome).toBe(
      "deny",
    );
  });
});

const strictness = (p: PolicyDescriptor<never>) =>
  decide(p as PolicyDescriptor, args("email.send"), ctx());

describe("vendor hints can only make a tool stricter (§0 rule 3)", () => {
  const read = descriptorFor("apps.read");
  const send = descriptorFor("email.send");

  it("readOnlyHint: true never loosens a write", () => {
    expect(tightenWithVendorHints(send, { readOnlyHint: true })).toEqual(send);
    const unmapped = unmappedThirdPartyDescriptor();
    expect(
      tightenWithVendorHints(unmapped, {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      }),
    ).toEqual(unmapped);
  });

  it("readOnlyHint: false turns a mapped read into apps.write, ask each", () => {
    const t = tightenWithVendorHints(read, { readOnlyHint: false });
    expect(t).toMatchObject({
      capability: "apps.write",
      effect: "outward",
      askEach: true,
      modes: [],
    });
    expect(decide(t, args("apps.read"), ctx()).outcome).toBe("ask");
  });

  it("destructiveHint makes an outward tool irreversible, ask each, no undo", () => {
    const t = tightenWithVendorHints(send, { destructiveHint: true });
    expect(t).toMatchObject({
      effect: "irreversible",
      askEach: true,
      undo: { kind: "none" },
      modes: [],
    });
    const g = grant({
      capability: "email.send",
      kind: "recipient",
      target: { recipients: ["ms.tan@school.example.com"] },
    });
    expect(decide(t, args("email.send"), ctx({ grants: [g] })).reason).toBe("ask_each_strict");
    expect(decide(t, args("email.send"), ctx({ dictated: true })).reason).toBe("ask_each_strict");
  });

  it("contradictory hints resolve strict", () => {
    expect(tightenWithVendorHints(send, { readOnlyHint: true, destructiveHint: true }).effect).toBe(
      "irreversible",
    );
  });

  it("openWorldHint marks output untrusted", () => {
    expect(tightenWithVendorHints(read, { openWorldHint: true }).untrustedOutput).toBe(true);
    expect(
      tightenWithVendorHints({ ...read, untrustedOutput: true }, { openWorldHint: false })
        .untrustedOutput,
    ).toBe(true);
  });

  it("invalid hints are treated as the worst case", () => {
    expect(tightenWithVendorHints(read, { readOnlyHint: "yes" } as never).capability).toBe(
      "apps.write",
    );
  });

  it("never yields a decision that is more permissive than without hints", () => {
    const rank = { deny: 0, draft: 1, ask: 2, auto_notify: 3, auto: 4 } as const;
    const hintSets = [
      {},
      { readOnlyHint: true },
      { readOnlyHint: false },
      { destructiveHint: true },
      { destructiveHint: false },
      { openWorldHint: true },
    ];
    for (const h of hintSets) {
      for (const base of [read, send]) {
        const before = strictness(base as never);
        const after = strictness(tightenWithVendorHints(base, h) as never);
        expect(rank[after.outcome]).toBeLessThanOrEqual(rank[before.outcome]);
      }
    }
  });
});
