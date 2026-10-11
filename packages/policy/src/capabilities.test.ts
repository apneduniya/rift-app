import { describe, expect, it } from "vitest";
import {
  CAPABILITIES,
  capabilitySpec,
  capabilitySpecs,
  grantKindAllowed,
  isNever,
} from "./capabilities.js";
import { renderMatrixMarkdown } from "./matrix-doc.js";

describe("capability vocabulary (ADR-0010 §0)", () => {
  it("has exactly one spec per capability, in vocabulary order", () => {
    expect(capabilitySpecs().map((s) => s.capability)).toEqual([...CAPABILITIES]);
  });

  it("has the 26 v1 capabilities", () => {
    expect(CAPABILITIES).toHaveLength(26);
  });

  it("marks exactly the last five as never in v1", () => {
    expect(CAPABILITIES.filter(isNever)).toEqual([
      "apps.send",
      "payment",
      "external.delete",
      "account.change",
      "policy.change",
    ]);
  });

  it("allows no grant of any kind on a never class", () => {
    for (const c of CAPABILITIES.filter(isNever)) {
      expect(grantKindAllowed(c, "once")).toBe(false);
      expect(grantKindAllowed(c, "recipient")).toBe(false);
    }
  });

  it.each([
    ["email.send", ["chat", "task", "recipient", "routine", "time_window", "domain"]],
    ["calendar.invite", ["chat", "task", "recipient", "routine", "time_window", "household"]],
    ["whatsapp.send", ["chat", "task", "recipient", "routine", "time_window"]],
    ["group.post", ["routine"]],
    ["vault.use", ["chat", "task", "site"]],
    ["booking.create", ["chat", "task", "site"]],
    ["calendar.write_family", ["calendar"]],
    ["browser.submit", []],
    ["apps.write", []],
    ["mail.read", []],
  ] as const)("%s allows standing grants %j", (capability, kinds) => {
    expect(capabilitySpec(capability).standingGrants).toEqual(kinds);
  });

  it("does not allow domain grants for anything but email", () => {
    expect(CAPABILITIES.filter((c) => grantKindAllowed(c, "domain"))).toEqual(["email.send"]);
  });

  it("throws on an unknown capability", () => {
    expect(() => capabilitySpec("teleport" as never)).toThrow(RangeError);
  });
});

describe("generated §1 matrix", () => {
  it("lists every capability once", () => {
    const md = renderMatrixMarkdown();
    for (const c of CAPABILITIES) {
      expect(md.split("\n").filter((l) => l.startsWith(`| \`${c}\` |`))).toHaveLength(1);
    }
  });

  it("matches the committed snapshot (docs and code cannot drift)", () => {
    expect(renderMatrixMarkdown()).toMatchSnapshot();
  });
});
