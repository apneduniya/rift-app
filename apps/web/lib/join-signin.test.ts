import { describe, expect, it } from "vitest";
import { joinSignIns, signInStart } from "./join-signin";

const ALL = { google: true, microsoft: true, email: true };
const EMAIL_ONLY = { google: false, microsoft: false, email: true };
const NONE = { google: false, microsoft: false, email: false };

describe("accepting an invite while signed out (OT-058)", () => {
  it("offers every sign-in the portal has, email included", () => {
    expect(joinSignIns(ALL)).toEqual(["google", "microsoft", "email"]);
    // Staging, 2026-11-09: only email sign-in was on, and the join page showed no button at all.
    expect(joinSignIns(EMAIL_ONLY)).toEqual(["email"]);
    expect(joinSignIns(NONE)).toEqual([]);
  });

  it("sends each choice to its own sign-in, and never to one that's off", () => {
    expect(signInStart("google", ALL)).toBe("/api/oauth/google/start");
    expect(signInStart("microsoft", ALL)).toBe("/api/oauth/microsoft/start");
    expect(signInStart("email", EMAIL_ONLY)).toBe("/signin/email");
    expect(signInStart(undefined, ALL)).toBe("/api/oauth/google/start");
    expect(signInStart("google", EMAIL_ONLY)).toBeNull();
    expect(signInStart("email", NONE)).toBeNull();
    expect(signInStart("https://evil.example.com", EMAIL_ONLY)).toBeNull();
  });
});
