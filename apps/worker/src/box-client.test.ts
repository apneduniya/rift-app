import { describe, expect, it } from "vitest";
import { limitedUntilOf } from "./box-client.js";

describe("plan usage limits from the box's rate_limits events (ADR-0005)", () => {
  const now = Date.UTC(2026, 9, 18, 12);
  const at = (h: number) => Math.floor(now / 1000) + h * 3600;

  it("Claude rejected: limited until the window's reset", () => {
    expect(
      limitedUntilOf({ status: "rejected", primary: { usedPercent: 100, resetsAt: at(2) } }, now),
    ).toBe(new Date(at(2) * 1000).toISOString());
  });

  it("Codex: a full window, until its reset; the latest of two full windows", () => {
    expect(
      limitedUntilOf(
        {
          primary: { usedPercent: 100, resetsAt: at(1) },
          secondary: { usedPercent: 40, resetsAt: at(90) },
        },
        now,
      ),
    ).toBe(new Date(at(1) * 1000).toISOString());
    expect(
      limitedUntilOf(
        {
          primary: { usedPercent: 100, resetsAt: at(1) },
          secondary: { usedPercent: 100, resetsAt: at(90) },
        },
        now,
      ),
    ).toBe(new Date(at(90) * 1000).toISOString());
  });

  it("no reset known: tried again in an hour; usable: null", () => {
    expect(limitedUntilOf({ status: "rejected" }, now)).toBe(
      new Date(now + 3_600_000).toISOString(),
    );
    expect(limitedUntilOf({ status: "allowed", primary: { usedPercent: 80 } }, now)).toBeNull();
    expect(limitedUntilOf({ status: "allowed_warning" }, now)).toBeNull();
  });
});
