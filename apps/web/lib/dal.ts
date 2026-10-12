import "server-only";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { config } from "./config";
import { db } from "./db";
import {
  cookieName,
  EMAIL_COOKIE,
  expiredCookie,
  GOOGLE_PENDING_COOKIE,
  SIGNUP_COOKIE,
  sessionCookieName,
} from "./names";
import {
  createSession,
  getProgress,
  pathFor,
  type Progress,
  revokeSession,
  SESSION_TTL_SECONDS,
  sessionUser,
  type Step,
} from "./onboarding";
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

/** Like `requireProgress`, but sends the person to their own step if they are elsewhere. */
export async function requireStep(...allowed: Array<Step | "done">): Promise<Progress> {
  const p = await requireProgress();
  const here: Step | "done" = p.status !== "onboarding" || p.step === null ? "done" : p.step;
  if (!allowed.includes(here)) redirect(pathFor(p));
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
  await clearSignupCookies();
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

/** Step 1's first name, carried through Google or email sign-in (signed, 30 minutes). */
export async function setSignupName(name: string): Promise<void> {
  await setSealed(SIGNUP_COOKIE, { name }, 1800);
}

export async function getSignupName(): Promise<string | null> {
  const v = await getSealed<{ name?: unknown }>(SIGNUP_COOKIE);
  return typeof v?.name === "string" ? v.name : null;
}

/** The address an email code was sent to (signed, 15 minutes); the code itself is never here. */
export async function setPendingEmail(email: string): Promise<void> {
  await setSealed(EMAIL_COOKIE, { email }, 900);
}

export async function getPendingEmail(): Promise<string | null> {
  const v = await getSealed<{ email?: unknown }>(EMAIL_COOKIE);
  return typeof v?.email === "string" ? v.email : null;
}

/**
 * A Google sign-in whose address Google does not vouch for, waiting for that address to be
 * confirmed with an email code before it can create or join an account (signed, 15 minutes).
 */
export interface PendingGoogle {
  subject: string;
  email: string;
  name: string | null;
}

export async function setPendingGoogle(p: PendingGoogle): Promise<void> {
  await setSealed(GOOGLE_PENDING_COOKIE, { ...p }, 900);
}

export async function getPendingGoogle(): Promise<PendingGoogle | null> {
  const v = await getSealed<Partial<PendingGoogle>>(GOOGLE_PENDING_COOKIE);
  if (typeof v?.subject !== "string" || typeof v.email !== "string") return null;
  return { subject: v.subject, email: v.email, name: typeof v.name === "string" ? v.name : null };
}

export async function clearSignupCookies(): Promise<void> {
  const jar = await cookies();
  const secure = config().secureCookies;
  for (const base of [SIGNUP_COOKIE, EMAIL_COOKIE, GOOGLE_PENDING_COOKIE])
    jar.set(expiredCookie(cookieName(base, secure), secure));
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
