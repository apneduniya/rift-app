/**
 * Cookie names, shared by `proxy.ts` (optimistic checks only) and the server modules. Over HTTPS
 * the session cookie uses the `__Host-` prefix (Secure, Path=/, no Domain).
 */
export const SESSION_COOKIE = "rift_session";
export const SECURE_SESSION_COOKIE = "__Host-rift_session";
export const SIGNUP_COOKIE = "rift_signup";
export const EMAIL_COOKIE = "rift_email";
export const OAUTH_COOKIE = "rift_oauth";
export const APPS_COOKIE = "rift_apps";

export const sessionCookieName = (secure: boolean): string =>
  secure ? SECURE_SESSION_COOKIE : SESSION_COOKIE;
