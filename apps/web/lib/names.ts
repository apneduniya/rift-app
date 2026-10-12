/**
 * Cookie names, shared by `proxy.ts` (optimistic checks only) and the server modules. Over HTTPS
 * cookies on `/` use the `__Host-` prefix (Secure, Path=/, no Domain: the browser refuses them
 * from a subdomain or over HTTP) and path-scoped ones use `__Secure-`.
 */
export const SESSION_COOKIE = "rift_session";
export const SECURE_SESSION_COOKIE = "__Host-rift_session";
export const SIGNUP_COOKIE = "rift_signup";
export const EMAIL_COOKIE = "rift_email";
/** A Google sign-in waiting for its email to be confirmed with a code (account linking). */
export const GOOGLE_PENDING_COOKIE = "rift_google_pending";
export const OAUTH_COOKIE = "rift_oauth";
export const APPS_COOKIE = "rift_apps";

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
