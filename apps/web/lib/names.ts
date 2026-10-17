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
export type ReturnPage = keyof typeof RETURN_PAGES;

export const returnPage = (next: unknown): ReturnPage | null =>
  typeof next === "string" && Object.hasOwn(RETURN_PAGES, next) ? (next as ReturnPage) : null;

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
