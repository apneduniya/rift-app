import { describe, expect, it } from "vitest";
import { PROFILE_SUGGESTIONS, SUGGESTED, TEMPLATES, template } from "./index.js";

describe("templates", () => {
  it("all validate and have unique slugs", () => {
    expect(new Set(TEMPLATES.map((t) => t.slug)).size).toBe(TEMPLATES.length);
    expect(template("morning-brief")?.name).toBe("Morning brief");
  });

  it("only reach the user (v1): no outward capabilities, no recipients", () => {
    for (const t of TEMPLATES) {
      expect(t.manifest.recipients).toEqual([]);
      // note.write is internal: the Trip page routine files bookings on the family's own page
      // (ADR-0029). Nothing reaches anyone else.
      const allowed = ["calendar.read", "mail.read", "memory.read", "message.self"];
      if (t.slug === "trip-page") allowed.push("note.write");
      expect(t.manifest.capabilities.every((c) => allowed.includes(c))).toBe(true);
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

  it("suggests the profile step's automations from real templates, three on (ADR-0023)", () => {
    for (const s of PROFILE_SUGGESTIONS) expect(template(s.slug)).toBeDefined();
    expect(PROFILE_SUGGESTIONS.filter((s) => s.on === true).map((s) => s.slug)).toEqual([
      "school-mail-calendar",
      "bills-due",
      "trip-page",
    ]);
    // Quiet when there's nothing, and nothing reaches anyone else. Report-only, except the Trip
    // page routine (ADR-0029), which also files bookings onto the family's own Trip page.
    for (const slug of ["school-mail-calendar", "bills-due", "trip-page", "homework-check"]) {
      const t = template(slug);
      expect(t?.quietIfEmpty).toBe(true);
      expect(t?.defaultMode).toBe(slug === "trip-page" ? "do_it" : "just_tell_me");
      expect(t?.manifest.recipients).toEqual([]);
    }
    expect(template("trip-page")?.manifest.capabilities).toEqual([
      "mail.read",
      "calendar.read",
      "memory.read",
      "note.write",
      "message.self",
    ]);
  });

  it("every template tells the agent how to report", () => {
    for (const t of TEMPLATES) expect(t.instructions).toContain("routine_report");
  });
});
