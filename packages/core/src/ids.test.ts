import { describe, expect, it } from "vitest";
import { isUuidv7, uuidv7, uuidv7Time } from "./ids.js";

describe("uuidv7", () => {
  it("has the v7 version and RFC 9562 variant", () => {
    expect(isUuidv7(uuidv7())).toBe(true);
  });

  it("round-trips the timestamp", () => {
    const t = Date.UTC(2026, 9, 11, 12, 0, 0, 123);
    expect(uuidv7Time(uuidv7(t))).toBe(t);
  });

  it("sorts by creation time", () => {
    const ids = [3, 1, 2].map((s) => uuidv7(1_700_000_000_000 + s * 1000));
    expect(ids.toSorted()).toEqual([ids[1], ids[2], ids[0]]);
  });

  it("is unique within the same millisecond", () => {
    const t = Date.now();
    const ids = new Set(Array.from({ length: 1000 }, () => uuidv7(t)));
    expect(ids.size).toBe(1000);
  });

  it("rejects out-of-range timestamps", () => {
    expect(() => uuidv7(-1)).toThrow(RangeError);
    expect(() => uuidv7(2 ** 48)).toThrow(RangeError);
  });

  it("rejects non-v7 ids", () => {
    expect(isUuidv7("00000000-0000-4000-8000-000000000000")).toBe(false);
    expect(() => uuidv7Time("not-a-uuid")).toThrow(TypeError);
  });
});
