import { describe, expect, it } from "vitest";
import { hashCode } from "./hash.js";
import { HASH_KEY } from "./test/fixtures.js";

describe("hashCode", () => {
  it("is deterministic per key and differs across keys", () => {
    expect(hashCode("K7QM4F2X", HASH_KEY)).toBe(hashCode("K7QM4F2X", HASH_KEY));
    expect(hashCode("K7QM4F2X", HASH_KEY)).not.toBe(hashCode("K7QM4F2X", `${HASH_KEY}x`));
  });

  it("refuses short keys", () => {
    expect(() => hashCode("K7QM4F2X", "short")).toThrow(RangeError);
  });
});
