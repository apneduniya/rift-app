import { describe, expect, it } from "vitest";
import {
  displayLinkCode,
  findLinkCodes,
  generateLinkCode,
  linkCodeMessage,
  looksLikeLinkMessage,
  normalizeLinkCode,
} from "./codes.js";

describe("link codes", () => {
  it("generates two groups of four Crockford characters", () => {
    expect(generateLinkCode()).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
  });

  it("normalises case, separators and Crockford aliases", () => {
    expect(normalizeLinkCode("k7qm-4f2x")).toBe("K7QM4F2X");
    expect(normalizeLinkCode("K7QM 4F2X")).toBe("K7QM4F2X");
    expect(normalizeLinkCode("OIL0-1234")).toBe("01101234");
  });

  it("rejects wrong lengths and letters outside the alphabet", () => {
    expect(normalizeLinkCode("K7QM-4F2")).toBeNull();
    expect(normalizeLinkCode("K7QM-4F2U")).toBeNull();
  });

  it("finds the code in the prefilled WhatsApp message", () => {
    expect(findLinkCodes("Hi Rift! My code is K7QM-4F2X")[0]).toBe("K7QM4F2X");
    expect(findLinkCodes("hello there")).toEqual([]);
  });

  it("puts the grouped form ahead of words that happen to look like codes", () => {
    const found = findLinkCodes("see you tomorrow, code K7QM-4F2X");
    expect(found[0]).toBe("K7QM4F2X");
    expect(found).toContain("T0M0RR0W");
  });

  it("finds a code typed with a space instead of a dash", () => {
    expect(findLinkCodes("code K7QM 4F2X")).toContain("K7QM4F2X");
  });

  it("caps the number of candidates", () => {
    expect(findLinkCodes("AAAA-AAAA BBBB-BBBB CCCC-CCCC DDDD-DDDD")).toHaveLength(3);
  });

  it("round-trips a generated code", () => {
    const code = generateLinkCode();
    expect(findLinkCodes(`Hi Rift! My code is ${code}`)[0]).toBe(code.replace("-", ""));
  });

  it("finds the code in Otie's message, without folding the OT prefix into it", () => {
    const code = generateLinkCode();
    const message = linkCodeMessage(code);
    expect(message).toBe(`Hi Otie, link my family. Code OT-${code}`);
    expect(findLinkCodes(message)[0]).toBe(code.replace("-", ""));
    expect(displayLinkCode("K7QM-4F2X")).toBe("OT-K7QM-4F2X");
  });

  it("reads the OT form typed by hand: lower case, spaces, no separators", () => {
    expect(findLinkCodes("hi otie code ot-k7qm-4f2x")[0]).toBe("K7QM4F2X");
    expect(findLinkCodes("OT K7QM 4F2X")[0]).toBe("K7QM4F2X");
    expect(findLinkCodes("OTK7QM4F2X")[0]).toBe("K7QM4F2X");
    // "OT" is never read as "0T" and joined to the code.
    expect(findLinkCodes("OT-K7QM-4F2X")).not.toContain("0TK7QM4F");
  });

  it("still reads the older Rift message", () => {
    expect(findLinkCodes("Hi Rift! My code is K7QM-4F2X")[0]).toBe("K7QM4F2X");
  });

  it("tells a link message from an ordinary one", () => {
    expect(looksLikeLinkMessage("Hi Otie, link my family. Code OT-AAAA-BBBB")).toBe(true);
    expect(looksLikeLinkMessage("code ot-aaaa-bbbb")).toBe(true);
    expect(looksLikeLinkMessage("what's on tomorrow?")).toBe(false);
  });
});
