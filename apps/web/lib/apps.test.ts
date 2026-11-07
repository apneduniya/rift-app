import { describe, expect, it } from "vitest";
import { connectableApp, connectPlan, googleRow } from "./apps";

describe("connectPlan: what one tap on Add starts", () => {
  it("Google is Gmail, then Google Calendar straight after", () => {
    expect(connectPlan("google")).toEqual({ first: "gmail", next: "google-calendar" });
    // Both are apps the portal can connect.
    expect(connectableApp("gmail")?.toolkit).toBe("gmail");
    expect(connectableApp("google-calendar")?.toolkit).toBe("googlecalendar");
  });

  it("any other app is just itself", () => {
    expect(connectPlan("outlook")).toEqual({ first: "outlook", next: null });
    expect(connectPlan("gmail")).toEqual({ first: "gmail", next: null });
    expect(connectPlan(null)).toEqual({ first: null, next: null });
  });

  it("is not a way round the catalog: a bundle's apps still go through connectableApp", () => {
    expect(connectableApp(connectPlan("nope").first)).toBeNull();
  });
});

describe("googleRow: the accounts step's Google row", () => {
  it("offers both in one tap, or only the one still missing", () => {
    expect(googleRow({ gmail: false, calendar: false }).app).toBe("google");
    expect(googleRow({ gmail: true, calendar: true }).app).toBe("google");
    // Gmail already there (bot review on #59): Calendar alone, no second Gmail sign-in.
    expect(googleRow({ gmail: true, calendar: false })).toEqual({
      app: "google-calendar",
      logos: ["google-calendar"],
      label: "Google Calendar",
    });
    expect(googleRow({ gmail: false, calendar: true }).app).toBe("gmail");
  });
});
