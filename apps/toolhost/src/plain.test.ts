import { notAllowed } from "@rift/tools";
import { describe, expect, it } from "vitest";
import { plain } from "./server.js";

const errorOf = (r: ReturnType<typeof notAllowed>) => (r.ok ? "" : r.error);

describe("tool errors shown on the portal", () => {
  it("keeps the plain reason when someone hasn't messaged Otie (OT-006)", () => {
    expect(plain(errorOf(notAllowed("whatsapp_first_contact")))).toBe(
      "They haven't messaged Otie yet, and Otie only messages people who have, so nothing was done.",
    );
  });

  it("falls back to the generic line when an error has no plain sentence", () => {
    expect(plain(errorOf(notAllowed("tier_denied")))).toBe(
      "That couldn't be done. Try again, or ask Otie in your chat.",
    );
  });
});
