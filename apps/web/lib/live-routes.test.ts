import { NextRequest } from "next/server";
import {
  getRedirectUrl,
  unstable_doesMiddlewareMatch,
  unstable_getResponseFromNextConfig,
} from "next/experimental/testing/server";
import { describe, expect, it } from "vitest";
import nextConfig from "../next.config";
import { config, proxy } from "../proxy";
import { returnPage, returnPageFor, returnPath } from "./names";

/**
 * A new live page path ships its own header entry, proxy matcher and return page together
 * (integration doc §2.1, ADR-0022, ADR-0029): `/p/trip/<id>` gets the portal's CSP plus
 * `no-store` and `noindex`, the optimistic sign-in redirect back to itself, and nothing changes
 * for shared token pages (`/p/<token>`), which send their own headers and need no session.
 */
const TRIP = "0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const TOKEN = "Zq8vXo3mP0aLk9Tt2sYd5Nw7Rb4Cj6Hf1Ge";

const ORIGIN = "https://app.otie.example.com";

async function headersFor(path: string): Promise<Headers> {
  return (await unstable_getResponseFromNextConfig({ url: `${ORIGIN}${path}`, nextConfig }))
    .headers;
}

/** The proxy's matcher (Next 16.4 still names the helper after middleware). */
const proxied = (path: string) => unstable_doesMiddlewareMatch({ config, nextConfig, url: path });

describe("live page routes (ADR-0022, ADR-0029)", () => {
  it.each(["/p/week", "/p/school/aarav", `/p/trip/${TRIP}`])(
    "%s: portal CSP, never cached, never indexed",
    async (path) => {
      const h = await headersFor(path);
      expect(h.get("content-security-policy")).toContain("frame-ancestors 'none'");
      expect(h.get("cache-control")).toBe("private, no-store");
      expect(h.get("x-robots-tag")).toMatch(/noindex/);
    },
  );

  it("leaves shared token pages to their own headers", async () => {
    const h = await headersFor(`/p/${TOKEN}`);
    expect(h.has("content-security-policy")).toBe(false);
    expect(h.has("cache-control")).toBe(false);
    expect(proxied(`/p/${TOKEN}`)).toBe(false);
  });

  it("sends a signed-out trip link to sign-in and back, by id only", () => {
    expect(proxied(`/p/trip/${TRIP}`)).toBe(true);
    expect(proxied(`/p/trip/${TRIP}/x`)).toBe(false);
    const res = proxy(new NextRequest(`${ORIGIN}/p/trip/${TRIP}`));
    expect(getRedirectUrl(res)).toBe(`${ORIGIN}/signin?next=trip-${TRIP}`);
    expect(returnPath(returnPage(`trip-${TRIP}`) ?? "week")).toBe(`/p/trip/${TRIP}`);
    for (const bad of [
      "trip-",
      "trip-penang",
      "trip-//evil.example.com",
      `trip-${TRIP}/x`,
      `trip-${TRIP.toUpperCase()}`,
    ])
      expect(returnPage(bad)).toBeNull();
    // A malformed id still goes to sign-in, just without a way back.
    expect(returnPageFor("/p/trip/%2F%2Fevil")).toBeNull();
    expect(returnPageFor("/p/trip/penang")).toBeNull();
  });
});
