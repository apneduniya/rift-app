import { describe, expect, it } from "vitest";
import { connectLinksFromEnv } from "./connect-links.js";

describe("chat connect links (OT-064)", () => {
  it("point at the portal, not the shared-pages host", () => {
    expect(
      connectLinksFromEnv({
        PUBLIC_URL: "https://app.otie.example",
        PAGE_BASE_URL: "https://share.otie.example",
        CONNECT_LINK_KEY: "k",
      }),
    ).toEqual({ baseUrl: "https://app.otie.example", key: "k" });
  });

  it("are off without the portal's URL or the key", () => {
    expect(
      connectLinksFromEnv({ PAGE_BASE_URL: "https://share.otie.example", CONNECT_LINK_KEY: "k" }),
    ).toBeUndefined();
    expect(connectLinksFromEnv({ PUBLIC_URL: "https://app.otie.example" })).toBeUndefined();
  });
});
