/**
 * Cookie names, shared by `proxy.ts` (optimistic checks only) and the server modules. Over HTTPS
 * cookies on `/` use the `__Host-` prefix (Secure, Path=/, no Domain: the browser refuses them
 * from a subdomain or over HTTP) and path-scoped ones use `__Secure-`.
 */
export const SESSION_COOKIE = "rift_session";
export const SECURE_SESSION_COOKIE = "__Host-rift_session";
/** An invite the person accepted before signing in (the token, signed, 30 minutes). */
export const JOIN_COOKIE = "rift_join";
/** The address a sign-in code was emailed to, between "send" and "check" (sealed). */
export const EMAIL_COOKIE = "rift_email";
export const OAUTH_COOKIE = "rift_oauth";
export const APPS_COOKIE = "rift_apps";

/**
 * Pages sign-in returns to (`/signin?next=week`). An allowlisted name, never a URL, so it can't
 * become an open redirect.
 */
export const RETURN_PAGES = { week: "/p/week" } as const;
/**
 * A fixed page, a child's School page (`school-<key>`, a slug or a member id only), a Trip page
 * (`trip-<id>`, a UUID only, ADR-0029), or a Vault login check (`vault-check-<id>`, Flow E1: the
 * link Otie sends opens after sign-in).
 */
export type ReturnPage =
  keyof typeof RETURN_PAGES | `school-${string}` | `trip-${string}` | `vault-check-${string}`;

/** Same pattern as `SCHOOL_NEXT` in @rift/core (kept here so the proxy bundle stays small). */
const SCHOOL_NEXT =
  /^school-([a-z0-9]{1,30}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/** Same pattern as `TRIP_NEXT` in @rift/core. */
const TRIP_NEXT = /^trip-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const CHECK_NEXT = /^vault-check-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const returnPage = (next: unknown): ReturnPage | null =>
  typeof next === "string" &&
  (Object.hasOwn(RETURN_PAGES, next) ||
    SCHOOL_NEXT.test(next) ||
    TRIP_NEXT.test(next) ||
    CHECK_NEXT.test(next))
    ? (next as ReturnPage)
    : null;

/** The path for an allowlisted return page. */
export const returnPath = (next: ReturnPage): string =>
  next.startsWith("school-")
    ? `/p/school/${next.slice("school-".length)}`
    : next.startsWith("trip-")
      ? `/p/trip/${next.slice("trip-".length)}`
      : next.startsWith("vault-check-")
        ? `/vault/check/${next.slice("vault-check-".length)}`
        : RETURN_PAGES[next as keyof typeof RETURN_PAGES];

/** The `next` value for a path the proxy sends to sign-in, if it's a live page. */
export function returnPageFor(pathname: string): ReturnPage | null {
  if (pathname === "/p/week") return "week";
  const check = /^\/vault\/check\/([^/]+)$/.exec(pathname);
  if (check?.[1]) return returnPage(`vault-check-${check[1]}`);
  const trip = /^\/p\/trip\/([^/]+)$/.exec(pathname);
  if (trip?.[1]) return returnPage(`trip-${trip[1]}`);
  const m = /^\/p\/school\/([^/]+)$/.exec(pathname);
  return m?.[1] ? returnPage(`school-${m[1]}`) : null;
}

export const sessionCookieName = (secure: boolean): string =>
  secure ? SECURE_SESSION_COOKIE : SESSION_COOKIE;

/** `__Host-` for cookies on `/`, `__Secure-` for path-scoped ones, nothing over plain HTTP. */
export const cookieName = (base: string, secure: boolean, pathScoped = false): string =>
  secure ? `${pathScoped ? "__Secure-" : "__Host-"}${base}` : base;

/**
 * Options that expire a cookie. Browsers ignore a `Set-Cookie` for a `__Host-`/`__Secure-` name
 * without `Secure` — and Next's `cookies().delete(name)` doesn't add it — so deletes carry the
 * same attributes the cookie was set with.
 */
export const expiredCookie = (name: string, secure: boolean, path = "/") => ({
  name,
  value: "",
  path,
  secure,
  httpOnly: true,
  sameSite: "lax" as const,
  expires: new Date(0),
});
