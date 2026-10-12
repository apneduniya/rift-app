import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { config } from "./config";
import { db } from "./db";
import { EMAIL_COOKIE, SIGNUP_COOKIE, sessionCookieName } from "./names";
import {
  getProgress,
  pathFor,
  type Progress,
  SESSION_TTL_SECONDS,
  sessionUser,
  type Step,
} from "./onboarding";
import { seal, unseal } from "./seal";

/**
 * Data Access Layer (ADR-0011): the only place pages, Server Actions and Route Handlers learn who
 * is signed in. The session is re-validated against the database on every call; `proxy.ts` only
 * does an optimistic cookie check.
 */
export async function currentUserId(): Promise<string | null> {
  const jar = await cookies();
  return sessionUser(db(), jar.get(sessionCookieName(config().secureCookies))?.value);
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

export async function setSessionCookie(token: string): Promise<void> {
  const c = config();
  (await cookies()).set(sessionCookieName(c.secureCookies), token, {
    httpOnly: true,
    secure: c.secureCookies,
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  });
}

export async function clearSessionCookie(): Promise<void> {
  (await cookies()).delete(sessionCookieName(config().secureCookies));
}

/** Step 1's first name, carried through Google or email sign-in (signed, 30 minutes). */
export async function setSignupName(name: string): Promise<void> {
  await setSealed(SIGNUP_COOKIE, { name }, 1800);
}

export async function getSignupName(): Promise<string | null> {
  const v = unseal<{ name?: unknown }>(
    (await cookies()).get(SIGNUP_COOKIE)?.value,
    config().cookieKey,
  );
  return typeof v?.name === "string" ? v.name : null;
}

/** The address an email code was sent to (signed, 15 minutes); the code itself is never here. */
export async function setPendingEmail(email: string): Promise<void> {
  await setSealed(EMAIL_COOKIE, { email }, 900);
}

export async function getPendingEmail(): Promise<string | null> {
  const v = unseal<{ email?: unknown }>(
    (await cookies()).get(EMAIL_COOKIE)?.value,
    config().cookieKey,
  );
  return typeof v?.email === "string" ? v.email : null;
}

export async function clearSignupCookies(): Promise<void> {
  const jar = await cookies();
  jar.delete(SIGNUP_COOKIE);
  jar.delete(EMAIL_COOKIE);
}

async function setSealed(name: string, value: object, ttl: number): Promise<void> {
  const c = config();
  (await cookies()).set(name, seal(value, c.cookieKey, ttl), {
    httpOnly: true,
    secure: c.secureCookies,
    sameSite: "lax",
    path: "/",
    maxAge: ttl,
  });
}
