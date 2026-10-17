import "server-only";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { config } from "./config";
import { db } from "./db";
import { cookieName, EMAIL_COOKIE, expiredCookie, JOIN_COOKIE, sessionCookieName } from "./names";
import {
  createSession,
  getProgress,
  pathFor,
  type Progress,
  revokeSession,
  SESSION_TTL_SECONDS,
  sessionUser,
} from "./onboarding";
import { currentStep, type Step } from "./steps";
import { clientIp } from "./request";
import { seal, unseal } from "./seal";

/**
 * Data Access Layer (ADR-0011): the only place pages, Server Actions and Route Handlers learn who
 * is signed in. The session is re-validated against the database on every call (absolute expiry,
 * idle timeout, revocation); `proxy.ts` only does an optimistic cookie check.
 */
export async function currentUserId(): Promise<string | null> {
  // Read the cookie first: it is what makes this request-time, before config is touched.
  const token = await currentSessionToken();
  return sessionUser(db(), token);
}

async function currentSessionToken(): Promise<string | undefined> {
  return (await cookies()).get(sessionCookieName(config().secureCookies))?.value;
}

/** The signed-in person's progress, or a redirect to sign-in. */
export async function requireProgress(): Promise<Progress> {
  const userId = await currentUserId();
  if (!userId) redirect("/signin");
  const progress = await getProgress(db(), userId);
  if (!progress || progress.status === "deleted") redirect("/signin");
  return progress;
}

/**
 * Like `requireProgress`, but sends the person to their own step (for their role) if they are
 * elsewhere, so nobody reaches a step that isn't theirs.
 */
export async function requireStep(...allowed: Array<Step | "done">): Promise<Progress> {
  const p = await requireProgress();
  if (!allowed.includes(currentStep(p))) redirect(pathFor(p));
  return p;
}

/**
 * The signed-in pages after sign-up (Home, Approvals, Connections, Automations, Settings): someone
 * still signing up goes back to their step.
 */
export async function requireMember(): Promise<Progress> {
  const p = await requireProgress();
  if (currentStep(p) !== "done") redirect(pathFor(p));
  return p;
}

/**
 * Signs the person in: any session the browser already had is revoked and a new token is issued
 * (no session fixation), and the short-lived sign-up cookies are cleared.
 */
export async function startSession(userId: string): Promise<void> {
  const previous = await currentSessionToken();
  if (previous) await revokeSession(db(), previous);
  const token = await createSession(db(), userId);
  const c = config();
  const jar = await cookies();
  jar.set(sessionCookieName(c.secureCookies), token, {
    httpOnly: true,
    secure: c.secureCookies,
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  });
}

/** Signs out here, or everywhere (every session of this user is revoked server-side). */
export async function endSession(scope: "this" | "everywhere"): Promise<void> {
  const token = await currentSessionToken();
  if (token) await revokeSession(db(), token, scope);
  await clearSessionCookie();
}

export async function clearSessionCookie(): Promise<void> {
  const secure = config().secureCookies;
  (await cookies()).set(expiredCookie(sessionCookieName(secure), secure));
}

/**
 * An invite accepted before signing in (Flow B/C step 1): the token waits in a signed cookie for
 * 30 minutes while the person signs in with Google or Microsoft; the callback redeems it.
 */
export async function setPendingJoin(token: string): Promise<void> {
  await setSealed(JOIN_COOKIE, { token }, 1800);
}

export async function getPendingJoin(): Promise<string | null> {
  const v = await getSealed<{ token?: unknown }>(JOIN_COOKIE);
  return typeof v?.token === "string" ? v.token : null;
}

export async function clearSignupCookies(): Promise<void> {
  const jar = await cookies();
  const secure = config().secureCookies;
  jar.set(expiredCookie(cookieName(JOIN_COOKIE, secure), secure));
  jar.set(expiredCookie(cookieName(EMAIL_COOKIE, secure), secure));
}

/** The address an email code was sent to, and the name typed with it (sealed, 15 minutes). */
export async function setPendingEmail(email: string, name: string | null): Promise<void> {
  await setSealed(EMAIL_COOKIE, { email, name }, 900);
}

export async function getPendingEmail(): Promise<{ email: string; name: string | null } | null> {
  const v = await getSealed<{ email?: unknown; name?: unknown }>(EMAIL_COOKIE);
  if (typeof v?.email !== "string") return null;
  return { email: v.email, name: typeof v.name === "string" ? v.name : null };
}

/** This request's client IP as seen through the trusted proxy (rate limits only). */
export async function requestIp(): Promise<string> {
  return clientIp(await headers(), config().trustedIpHeader);
}

async function setSealed(base: string, value: object, ttl: number): Promise<void> {
  const c = config();
  (await cookies()).set(cookieName(base, c.secureCookies), seal(value, c.cookieKey, ttl), {
    httpOnly: true,
    secure: c.secureCookies,
    sameSite: "lax",
    path: "/",
    maxAge: ttl,
  });
}

async function getSealed<T>(base: string): Promise<T | null> {
  const jar = await cookies();
  const c = config();
  const value = jar.get(cookieName(base, c.secureCookies))?.value;
  // Checking expiry reads the clock: request time only (not in a prefetch prerender).
  await connection();
  return unseal<T>(value, c.cookieKey);
}
