import { describe, expect, it } from "vitest";
import { PROFILE_AGE, sameChild } from "./family-rules";

/** Family and access rules (2026-10-22). Fictional names. */
describe("family rules", () => {
  it("keeps child profiles to ages 0 to 12, as the prototype asks", () => {
    expect([PROFILE_AGE.min, PROFILE_AGE.max]).toEqual([0, 12]);
    expect(PROFILE_AGE.error).toContain("0 to 12");
  });

  it("warns about a child already in the family by first name (live run 3)", () => {
    const family = {
      members: [
        { name: "Mei Lim", role: "admin" },
        { name: "Aarav Lim", role: "child_profile" },
        { name: "Daniel Lim", role: "co_admin" },
      ],
      invites: [{ name: "Zara", role: "child" }],
    };
    // Mei invites a new "Aarav" while the profile "Aarav Lim" exists.
    expect(sameChild("Aarav", family)).toBe("Aarav Lim");
    expect(sameChild("  aarav  ", family)).toBe("Aarav Lim");
    // An open invite counts too; parents don't.
    expect(sameChild("Zara", family)).toBe("Zara");
    expect(sameChild("Daniel", family)).toBeNull();
    expect(sameChild("Ethan", family)).toBeNull();
    expect(sameChild("", family)).toBeNull();
  });
});
