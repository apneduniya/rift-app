import { describe, expect, it } from "vitest";
import { fixTarget } from "./automations";

describe("fixTarget (Automations' Fix it)", () => {
  const fine = { planNeedsYou: false, accountNeedsYou: false };
  it("links nowhere for a run that worked or is still running", () => {
    expect(fixTarget("result", { ...fine, planNeedsYou: true })).toBeNull();
    expect(fixTarget(null, { ...fine, planNeedsYou: true })).toBeNull();
  });
  it("sends a failed run to Connections when the AI plan needs a sign-in", () => {
    expect(fixTarget("failed", { ...fine, planNeedsYou: true })).toBe("/connections");
    expect(fixTarget("interrupted", { ...fine, planNeedsYou: true })).toBe("/connections");
  });
  it("sends a blocked run to Connections when an account needs a sign-in", () => {
    expect(fixTarget("blocked", { ...fine, accountNeedsYou: true })).toBe("/connections");
    expect(fixTarget("failed", { ...fine, accountNeedsYou: true })).toBeNull();
  });
  it("offers no link when the cause isn't known", () => {
    expect(fixTarget("blocked", fine)).toBeNull();
  });
});
