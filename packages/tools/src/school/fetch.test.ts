import type { LookupAddress } from "node:dns";
import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { type FeedGet, fetchFeed, guardedLookup, isBlockedAddress } from "./fetch.js";

const resolveTo =
  (...addresses: string[]) =>
  (
    _host: string,
    _o: { all: true },
    cb: (e: NodeJS.ErrnoException | null, a: LookupAddress[]) => void,
  ) =>
    cb(
      null,
      addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })),
    );

describe("isBlockedAddress", () => {
  it.each([
    "127.0.0.1",
    "10.1.2.3",
    "172.20.0.1",
    "192.168.1.10",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "224.0.0.1",
    "::1",
    "::",
    "fe80::1",
    "fd00::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "64:ff9b::a00:1",
    "2002:c0a8:101::1",
    "not-an-ip",
  ])("blocks %s", (a) => {
    expect(isBlockedAddress(a)).toBe(true);
  });

  it.each(["93.184.216.34", "8.8.8.8", "2606:2800:220:1:248:1893:25c8:1946"])("allows %s", (a) => {
    expect(isBlockedAddress(a)).toBe(false);
  });
});

describe("guardedLookup", () => {
  it("refuses a name that resolves to any private address, in both call shapes", async () => {
    const lookup = guardedLookup(resolveTo("93.184.216.34", "10.0.0.5"));
    const err = await new Promise((r) => lookup("cal.example.com", { all: true }, (e) => r(e)));
    expect(err).toBeInstanceOf(Error);
    const one = guardedLookup(resolveTo("93.184.216.34"));
    const got = await new Promise((r) =>
      one("cal.example.com", {}, (e, address, family) => r([e, address, family])),
    );
    expect(got).toEqual([null, "93.184.216.34", 4]);
    const all = await new Promise((r) => one("cal.example.com", { all: true }, (_e, a) => r(a)));
    expect(all).toEqual([{ address: "93.184.216.34", family: 4 }]);
  });

  it("stops a real https request before it connects to a private address", async () => {
    const r = await fetchFeed("https://cal.example.com/feed.ics", {
      resolve: resolveTo("127.0.0.1"),
    });
    expect(r).toEqual({ ok: false, reason: "blocked" });
  });
});

const response = (status: number, body = "", headers: Record<string, string> = {}) => ({
  status,
  headers,
  body: Readable.from([Buffer.from(body)]),
});

const big: FeedGet = async () => response(200, "x".repeat(50));
const declared: FeedGet = async () => response(200, "", { "content-length": "999" });
const notFound: FeedGet = async () => response(404);
const slow: FeedGet = (_u, _l, signal) =>
  new Promise((_r, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
const never: FeedGet = async () => {
  throw new Error("should not run");
};

describe("fetchFeed", () => {
  it("follows a redirect to another public https link and re-checks it", async () => {
    const seen: string[] = [];
    const get: FeedGet = async (url) => {
      seen.push(url);
      return url.endsWith("/old")
        ? response(302, "", { location: "https://new.example.com/feed.ics" })
        : response(200, "BEGIN:VCALENDAR\r\nEND:VCALENDAR");
    };
    const r = await fetchFeed("webcal://old.example.com/old", { get });
    expect(r).toMatchObject({ ok: true, url: "https://new.example.com/feed.ics" });
    expect(seen).toEqual(["https://old.example.com/old", "https://new.example.com/feed.ics"]);
  });

  it.each([
    "http://new.example.com/feed.ics",
    "https://127.0.0.1/feed.ics",
    "https://metadata.google.internal:8080/x",
    "file:///etc/passwd",
  ])("refuses a redirect to %s", async (location) => {
    const get: FeedGet = async () => response(301, "", { location });
    expect(await fetchFeed("https://a.example.com/x", { get })).toEqual({
      ok: false,
      reason: "blocked",
    });
  });

  it("gives up after three redirects", async () => {
    let n = 0;
    const get: FeedGet = async () =>
      response(302, "", { location: `https://a.example.com/${n++}` });
    expect(await fetchFeed("https://a.example.com/x", { get })).toEqual({
      ok: false,
      reason: "redirects",
    });
  });

  it("caps the body, by header and by bytes read", async () => {
    expect(await fetchFeed("https://a.example.com/x", { get: big, maxBytes: 10 })).toEqual({
      ok: false,
      reason: "too_big",
    });
    expect(await fetchFeed("https://a.example.com/x", { get: declared, maxBytes: 10 })).toEqual({
      ok: false,
      reason: "too_big",
    });
  });

  it("reports HTTP errors and time-outs", async () => {
    expect(await fetchFeed("https://a.example.com/x", { get: notFound })).toEqual({
      ok: false,
      reason: "http",
      status: 404,
    });
    expect(await fetchFeed("https://a.example.com/x", { get: slow, timeoutMs: 20 })).toEqual({
      ok: false,
      reason: "timeout",
    });
  });

  it("refuses bad links before any request", async () => {
    expect(await fetchFeed("http://a.example.com/x", { get: never })).toEqual({
      ok: false,
      reason: "bad_link",
    });
  });
});
