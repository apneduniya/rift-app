import { describe, expect, it } from "vitest";
import { PROFILE_AGE } from "./family-rules";

/** Family and access rules (2026-10-22). Fictional names. */
describe("family rules", () => {
  it("keeps child profiles to ages 0 to 12, as the prototype asks", () => {
    expect([PROFILE_AGE.min, PROFILE_AGE.max]).toEqual([0, 12]);
    expect(PROFILE_AGE.error).toContain("0 to 12");
  });
});
