import { describe, expect, it } from "vitest";
import { connectableApp, connectPlan } from "./apps";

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
