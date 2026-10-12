/**
 * Request checks for Route Handlers. Server Actions already compare Origin with Host (Next.js);
 * Route Handlers that change state on POST check it here (CSRF), against the configured public
 * origin rather than anything the request says about itself.
 */
export function sameOrigin(headers: Headers, publicUrl: string): boolean {
  const expected = new URL(publicUrl).origin;
  const origin = headers.get("origin");
  if (origin) return origin === expected;
  // No Origin (some older browsers on same-origin POST): accept only an explicit same-origin fetch.
  return headers.get("sec-fetch-site") === "same-origin";
}

/**
 * The client IP for rate limits. Only a header the edge proxy sets is trusted (e.g.
 * `cf-connecting-ip`); otherwise the last `x-forwarded-for` hop, which the nearest proxy appends
 * and a client cannot choose. Never stored raw: callers hash it with a key.
 */
export function clientIp(headers: Headers, trustedHeader: string | null): string {
  if (trustedHeader) {
    const v = headers.get(trustedHeader)?.trim();
    if (v) return v.slice(0, 64);
  }
  const hops = headers
    .get("x-forwarded-for")
    ?.split(",")
    .map((h) => h.trim())
    .filter(Boolean);
  return hops?.at(-1)?.slice(0, 64) ?? "unknown";
}
