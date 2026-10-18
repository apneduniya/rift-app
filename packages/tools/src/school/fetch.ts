import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { request } from "node:https";
import type { IncomingHttpHeaders } from "node:http";
import { BlockList, isIP, type LookupFunction } from "node:net";
import type { Readable } from "node:stream";
import { normaliseFeedUrl } from "@rift/core";

/**
 * Fetches a school calendar link without letting it reach anything inside our network (SSRF,
 * ADR-0024): https only, every address a name resolves to must be public (checked at connect
 * time, in the socket's own lookup, so a DNS answer can't change between check and use), each
 * redirect is checked again, one time budget covers every hop, and the body is capped. No
 * cookies, no credentials, no decompression.
 */
export const FEED_MAX_BYTES = 2 * 1024 * 1024;
export const FEED_TIMEOUT_MS = 10_000;
export const FEED_MAX_REDIRECTS = 3;

export type FeedFetch =
  | { ok: true; text: string; url: string }
  | {
      ok: false;
      reason: "bad_link" | "blocked" | "too_big" | "timeout" | "redirects" | "network" | "http";
      status?: number;
    };

// Two lists: a single BlockList matches IPv4 addresses against IPv4-mapped IPv6 rules too.
const blocked4 = new BlockList();
const blocked6 = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  blocked4.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [
  ["::", 128],
  ["::1", 128],
  // IPv4-mapped, IPv4-translated, NAT64 and 6to4 can all carry a private IPv4 address.
  ["::ffff:0:0", 96],
  ["::ffff:0:0:0", 96],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["2002::", 16],
  ["100::", 64],
  ["2001::", 32],
  ["2001:db8::", 32],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
] as const)
  blocked6.addSubnet(net, bits, "ipv6");

/** True for anything that isn't a public unicast address (or isn't an address at all). */
export function isBlockedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return blocked4.check(address, "ipv4");
  if (family === 6) {
    const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address)?.[1];
    if (mapped) return true;
    return blocked6.check(address, "ipv6");
  }
  return true;
}

type Resolve = (
  hostname: string,
  options: { all: true },
  callback: (error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void,
) => void;

export class BlockedAddressError extends Error {
  readonly code = "ERR_BLOCKED_ADDRESS";
  constructor() {
    super("address not allowed");
  }
}

/**
 * A socket `lookup` that resolves every address and refuses the connection if any of them is
 * private (a name pointing at both a public and an internal address is refused outright). Handles
 * both shapes Node calls it with (`all: true` for Happy Eyeballs, or a single address).
 */
export function guardedLookup(resolve: Resolve = dnsLookup as unknown as Resolve): LookupFunction {
  return (hostname, options, callback) => {
    resolve(hostname, { all: true }, (error, addresses) => {
      if (error) return callback(error, "", 0);
      const list = addresses.filter((a) => a.family === 4 || a.family === 6);
      if (list.length === 0 || list.some((a) => isBlockedAddress(a.address)))
        return callback(new BlockedAddressError(), "", 0);
      if ((options as { all?: boolean }).all)
        return (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, list);
      const first = list[0] as LookupAddress;
      callback(null, first.address, first.family);
    });
  };
}

export interface FeedResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: Readable;
}

/** One GET, no redirects followed. */
export type FeedGet = (
  url: string,
  lookup: LookupFunction,
  signal: AbortSignal,
) => Promise<FeedResponse>;

export const httpsGet: FeedGet = (url, lookup, signal) =>
  new Promise((resolvePromise, reject) => {
    const req = request(
      url,
      {
        method: "GET",
        lookup,
        signal,
        agent: false,
        headers: {
          accept: "text/calendar, text/plain;q=0.5, */*;q=0.1",
          "accept-encoding": "identity",
          "user-agent": "Otie-calendar/1.0",
        },
      },
      (res) => resolvePromise({ status: res.statusCode ?? 0, headers: res.headers, body: res }),
    );
    req.on("error", reject);
    req.end();
  });

async function readCapped(body: Readable, max: number): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of body) {
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += b.length;
    if (size > max) {
      body.destroy();
      return null;
    }
    chunks.push(b);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export interface FetchFeedOptions {
  get?: FeedGet;
  resolve?: Resolve;
  timeoutMs?: number;
  maxBytes?: number;
}

export async function fetchFeed(raw: string, opts: FetchFeedOptions = {}): Promise<FeedFetch> {
  const get = opts.get ?? httpsGet;
  const lookup = guardedLookup(opts.resolve);
  const maxBytes = opts.maxBytes ?? FEED_MAX_BYTES;
  const signal = AbortSignal.timeout(opts.timeoutMs ?? FEED_TIMEOUT_MS);
  const first = normaliseFeedUrl(raw);
  if (!first.ok) return { ok: false, reason: "bad_link" };
  let url = first.url;
  try {
    for (let hop = 0; hop <= FEED_MAX_REDIRECTS; hop++) {
      const res = await get(url, lookup, signal);
      if (res.status >= 300 && res.status < 400 && res.headers.location) {
        res.body.resume();
        const next = normaliseFeedUrl(new URL(res.headers.location, url).toString());
        if (!next.ok) return { ok: false, reason: "blocked" };
        url = next.url;
        continue;
      }
      if (res.status !== 200) {
        res.body.resume();
        return { ok: false, reason: "http", status: res.status };
      }
      if (Number(res.headers["content-length"] ?? 0) > maxBytes) {
        res.body.destroy();
        return { ok: false, reason: "too_big" };
      }
      const encoding = res.headers["content-encoding"];
      if (encoding && encoding !== "identity") {
        res.body.destroy();
        return { ok: false, reason: "network" };
      }
      const text = await readCapped(res.body, maxBytes);
      return text === null ? { ok: false, reason: "too_big" } : { ok: true, text, url };
    }
    return { ok: false, reason: "redirects" };
  } catch (error) {
    if (error instanceof BlockedAddressError) return { ok: false, reason: "blocked" };
    const name = error instanceof Error ? error.name : "";
    if (name === "TimeoutError" || name === "AbortError" || signal.aborted)
      return { ok: false, reason: "timeout" };
    return { ok: false, reason: "network" };
  }
}
