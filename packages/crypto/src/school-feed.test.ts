import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DevKeyProvider } from "./providers.js";
import {
  openSchoolFeedUrl,
  schoolFeedKeysFromEnv,
  schoolFeedUrlHash,
  sealSchoolFeedUrl,
} from "./school-feed.js";

const FEED_URL = "https://cal.example.com/ical/secret-token.ics";
const feed = { id: "f1", householdId: "h1", childMemberId: "c1" };

describe("school calendar link secrets (ADR-0023)", () => {
  it("round-trips, and opens only for its own row", async () => {
    const keys = new DevKeyProvider(new Uint8Array(randomBytes(32)));
    const sealed = await sealSchoolFeedUrl(keys, feed, FEED_URL);
    expect(sealed).not.toContain("secret-token");
    expect(await openSchoolFeedUrl(keys, feed, sealed)).toBe(FEED_URL);
    await expect(
      openSchoolFeedUrl(keys, { ...feed, childMemberId: "c2" }, sealed),
    ).rejects.toThrow();
    await expect(openSchoolFeedUrl(keys, { ...feed, id: "f2" }, sealed)).rejects.toThrow();
  });

  it("hashes per family", () => {
    expect(schoolFeedUrlHash("h1", FEED_URL)).toMatch(/^[0-9a-f]{64}$/);
    expect(schoolFeedUrlHash("h1", FEED_URL)).not.toBe(schoolFeedUrlHash("h2", FEED_URL));
  });

  it("reads the key from the environment, never a dev key in production", () => {
    expect(schoolFeedKeysFromEnv({}, false)).toBeNull();
    const dev = { SCHOOL_FEED_DEV_KEY: "ab".repeat(32) };
    expect(schoolFeedKeysFromEnv(dev, false)).toBeInstanceOf(DevKeyProvider);
    expect(() => schoolFeedKeysFromEnv(dev, true)).toThrow(/KMS/);
    expect(() => schoolFeedKeysFromEnv({ SCHOOL_FEED_DEV_KEY: "short" }, false)).toThrow(/64 hex/);
  });
});
