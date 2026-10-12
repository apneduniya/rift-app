import { describe, expect, it } from "vitest";
import { TEMPLATES, template } from "./index.js";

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

  it("every template tells the agent how to report", () => {
    for (const t of TEMPLATES) expect(t.instructions).toContain("routine_report");
  });
});
