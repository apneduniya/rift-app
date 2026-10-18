import { describe, expect, it } from "vitest";
import {
  ProfileDetailsSchema,
  profileDetailLine,
  profileKey,
  ProfileReportItemSchema,
  profileStatement,
  sourceCountText,
} from "./profile.js";

describe("profile candidates (ADR-0023)", () => {
  it("validates each kind strictly, with caps", () => {
    expect(
      ProfileDetailsSchema.safeParse({ kind: "child", name: "Aarav", school_level: "Sec 2" })
        .success,
    ).toBe(true);
    expect(ProfileDetailsSchema.safeParse({ kind: "child", name: "x".repeat(81) }).success).toBe(
      false,
    );
    expect(
      ProfileDetailsSchema.safeParse({ kind: "partner", name: "Arjun", age: 40 }).success,
    ).toBe(false);
    expect(
      ProfileDetailsSchema.safeParse({ kind: "upcoming_date", name: "PTM", date: "next week" })
        .success,
    ).toBe(false);
  });

  it("accepts only refs of the scan's form as sources", () => {
    const base = { details: { kind: "partner", name: "Arjun" }, quote: "Arjun and I" };
    expect(ProfileReportItemSchema.safeParse({ ...base, sources: ["m1", "e20"] }).success).toBe(
      true,
    );
    expect(ProfileReportItemSchema.safeParse({ ...base, sources: ["msg-1"] }).success).toBe(false);
    expect(ProfileReportItemSchema.safeParse({ ...base, sources: [] }).success).toBe(false);
  });

  it("renders statements and lines in code", () => {
    const child = {
      kind: "child" as const,
      name: "Aarav",
      school_level: "Sec 2",
      school: "Raffles Institution",
      platforms: ["SLS"],
    };
    expect(profileStatement(child)).toBe(
      "Aarav is my child, Sec 2, at Raffles Institution. School platforms: SLS.",
    );
    expect(profileDetailLine(child)).toBe("Sec 2 · Raffles Institution · SLS");
    expect(profileStatement({ kind: "work", name: "Acme", role: "designer" })).toBe(
      "I work at Acme as designer.",
    );
    expect(profileKey({ kind: "child", name: "  Aarav  Shah " })).toBe("child:aarav shah");
  });

  it("says where it was found", () => {
    expect(sourceCountText(14, 0)).toBe("found in 14 mails");
    expect(sourceCountText(1, 0)).toBe("found in 1 mail");
    expect(sourceCountText(0, 3)).toBe("found in 3 calendar events");
    expect(sourceCountText(2, 1)).toBe("found in 2 mails and 1 event");
  });
});
