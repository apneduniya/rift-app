import { describe, expect, it } from "vitest";
import { currentStep, landingPath, nextStep, pathFor, stepNumber, stepsFor } from "./steps";

const at = (step: "ai" | "family" | "sharing", role: "child" | "admin" | "co_admin") => ({
  status: "onboarding",
  step,
  role,
});

describe("sign-up steps per role", () => {
  it("follow Flows A, B and C", () => {
    expect(stepsFor("admin")).toEqual([
      "whatsapp",
      "accounts",
      "ai",
      "profile",
      "personality",
      "family",
      "school",
    ]);
    expect(stepsFor("co_admin")).toEqual([
      "whatsapp",
      "accounts",
      "ai",
      "profile",
      "personality",
      "sharing",
    ]);
    // An adult (ADR-0035) signs up as a co-admin does, never through the owner's family steps.
    expect(stepsFor("adult")).toEqual(stepsFor("co_admin"));
    expect(nextStep("adult", "personality")).toBe("sharing");
    expect(stepsFor("child")).toEqual(["whatsapp", "personality"]);
    expect(stepsFor(null)).toEqual(stepsFor("admin"));
  });

  it("move on per role, and end after the last step", () => {
    expect(nextStep("child", "whatsapp")).toBe("personality");
    expect(nextStep("child", "personality")).toBeNull();
    expect(nextStep("co_admin", "personality")).toBe("sharing");
    expect(nextStep("admin", "school")).toBeNull();
  });

  it("send someone at a step their role does not have to one of their own", () => {
    expect(pathFor(at("ai", "child"))).toBe("/start/personality");
    expect(currentStep(at("family", "child"))).toBe("whatsapp");
    expect(pathFor(at("sharing", "admin"))).toBe("/start/whatsapp");
    expect(pathFor(at("family", "co_admin"))).toBe("/start/sharing");
    expect(pathFor({ status: "active", step: null, role: "admin" })).toBe("/start/done");
  });

  it("land people whose setup is done on Home, everyone else on their step", () => {
    expect(landingPath({ status: "active", step: null, role: "admin" })).toBe("/home");
    expect(landingPath({ status: "active", step: null, role: "child" })).toBe("/home");
    expect(landingPath(at("family", "admin"))).toBe("/start/family");
    expect(landingPath(at("ai", "child"))).toBe("/start/personality");
  });

  it("number screens with sign-in first and the first page last", () => {
    expect(stepNumber("admin", "whatsapp")).toEqual({ n: 2, of: 9 });
    expect(stepNumber("admin", "done")).toEqual({ n: 9, of: 9 });
    expect(stepNumber("child", "personality")).toEqual({ n: 3, of: 4 });
    expect(stepNumber(null, "signin")).toEqual({ n: 1, of: 9 });
    expect(stepNumber("co_admin", "signin")).toEqual({ n: 1, of: 8 });
  });
});
