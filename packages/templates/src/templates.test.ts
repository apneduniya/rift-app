import { describe, expect, it } from "vitest";
import { SUGGESTED, TEMPLATES, template } from "./index.js";

describe("templates", () => {
  it("all validate and have unique slugs", () => {
    expect(new Set(TEMPLATES.map((t) => t.slug)).size).toBe(TEMPLATES.length);
    expect(template("morning-brief")?.name).toBe("Morning brief");
  });

  it("only reach the user (v1): no outward capabilities, no recipients", () => {
    for (const t of TEMPLATES) {
      expect(t.manifest.recipients).toEqual([]);
      expect(
        t.manifest.capabilities.every((c) =>
          ["calendar.read", "mail.read", "memory.read", "message.self"].includes(c),
        ),
      ).toBe(true);
    }
  });

  it("keeps the managed daily summary out of the suggestions, silent when empty", () => {
    const daily = template("daily-summary");
    expect(daily?.managed).toBe(true);
    expect(daily?.quietIfEmpty).toBe(true);
    expect(daily?.trigger).toEqual({ rrule: "FREQ=DAILY", at: "18:00" });
    expect(SUGGESTED.map((t) => t.slug)).not.toContain("daily-summary");
    expect(SUGGESTED.length).toBe(TEMPLATES.length - 1);
  });

  it("every template tells the agent how to report", () => {
    for (const t of TEMPLATES) expect(t.instructions).toContain("routine_report");
  });
});
