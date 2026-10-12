import { randomInt } from "node:crypto";
import { generateLinkCode, normalizeLinkCode, uuidv7 } from "@rift/core";
import {
  type Database,
  ensureMyHousehold,
  hashCode,
  issueEmailCode,
  issueLinkCode,
  redeemEmailCode,
  resolveAuthIdentity,
  resolveWebSession,
  schema,
  withSystem,
  withUser,
} from "@rift/db";
import { and, eq, inArray, isNotNull, ne } from "drizzle-orm";
import { planEligible, type Provider } from "./box";
import { randomToken, sha256 } from "./seal";

/**
 * Web sign-up (ADR-0015 §2a, open sign-up 2026-10-12) as plain functions over the database, so
 * they can be tested without Next.js. Steps: (1) you — first name, then Google or email sign-in;
 * (2) connect your AI (Claude and/or ChatGPT); (3) connect apps (optional); (4) say hi on
 * WhatsApp. Every user-scoped query runs inside `withUser` (RLS); the only cross-user lookups are
 * the SECURITY DEFINER entry points in @rift/db.
 */

export type Step = "plan" | "apps" | "whatsapp";

/** First name from step 1: trimmed, 1–40 characters, no control characters. */
export function cleanName(input: string): string | null {
  const name = input.replace(/\p{C}/gu, "").replace(/\s+/g, " ").trim();
  return name.length >= 1 && name.length <= 40 ? name : null;
}

export function normalizeEmail(input: string): string | null {
  const e = input.trim().toLowerCase();
  return e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : null;
}

export type SignInIdentity =
  { provider: "google"; subject: string; email: string } | { provider: "email"; email: string };

export type SignInResult = { kind: "existing" | "created"; userId: string };

/**
 * Google or email sign-in finished. A known identity signs in; a new one creates the account
 * (status onboarding, step "plan") with the first name from step 1.
 */
export async function signIn(
  db: Database,
  identity: SignInIdentity,
  name: string | null,
): Promise<SignInResult> {
  const subject = identity.provider === "google" ? identity.subject : identity.email;
  const existing = await withSystem(db, (tx) =>
    resolveAuthIdentity(tx, identity.provider, subject),
  );
  if (existing) return { kind: "existing", userId: existing };

  const userId = uuidv7();
  await withUser(db, userId, async (tx) => {
    await tx.insert(schema.users).values({
      id: userId,
      displayName: name,
      status: "onboarding",
      onboardingStep: "plan",
    });
    await tx.insert(schema.authIdentities).values({
      id: uuidv7(),
      userId,
      provider: identity.provider,
      subject,
      email: identity.email,
    });
  });
  return { kind: "created", userId };
}

export const EMAIL_CODE_TTL_SECONDS = 10 * 60;

const emailHash = (email: string, key: string) => hashCode(`email:${email}`, key);

/**
 * Email sign-in, part 1: a 6-digit code for this address (stored as a keyed hash; the caller
 * emails it). Null when the address has asked too often.
 */
export async function startEmailSignIn(
  db: Database,
  email: string,
  key: string,
): Promise<{ code: string } | null> {
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const ok = await withSystem(db, (tx) =>
    issueEmailCode(tx, {
      id: uuidv7(),
      emailHash: emailHash(email, key),
      codeHash: hashCode(`email-code:${code}`, key),
      ttlSeconds: EMAIL_CODE_TTL_SECONDS,
    }),
  );
  return ok ? { code } : null;
}

/** Email sign-in, part 2: the code the person typed. True once for the right code. */
export async function verifyEmailCode(
  db: Database,
  email: string,
  code: string,
  key: string,
): Promise<boolean> {
  const digits = code.replace(/\D/g, "");
  if (digits.length !== 6) return false;
  return withSystem(db, (tx) =>
    redeemEmailCode(tx, emailHash(email, key), hashCode(`email-code:${digits}`, key)),
  );
}

export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;

/** A new portal session; returns the cookie token (only its hash is stored). */
export async function createSession(db: Database, userId: string): Promise<string> {
  const token = randomToken(32);
  await withUser(db, userId, (tx) =>
    tx.insert(schema.webSessions).values({
      id: uuidv7(),
      userId,
      tokenHash: sha256(token),
      expiresAt: new Date(Date.now() + SESSION_TTL_SECONDS * 1000),
    }),
  );
  return token;
}

export async function sessionUser(db: Database, token: string | undefined): Promise<string | null> {
  if (!token || token.length > 200) return null;
  return withSystem(db, (tx) => resolveWebSession(tx, sha256(token)));
}

export async function revokeSession(db: Database, token: string): Promise<void> {
  const userId = await sessionUser(db, token);
  if (!userId) return;
  await withUser(db, userId, (tx) =>
    tx
      .update(schema.webSessions)
      .set({ revokedAt: new Date() })
      .where(eq(schema.webSessions.tokenHash, sha256(token))),
  );
}

export type AppRowStatus = "ok" | "needs_reauth" | "revoked";
const RANK: Record<AppRowStatus, number> = { ok: 0, needs_reauth: 1, revoked: 2 };

export interface ConnectedPlan {
  provider: Provider;
  planType: string | null;
  shared: boolean;
}

export interface Progress {
  userId: string;
  displayName: string | null;
  email: string | null;
  status: "onboarding" | "active" | "paused" | "deleted";
  step: Step | null;
  plans: ConnectedPlan[];
  /** Apps connected through Composio, by toolkit slug (best status if several accounts). */
  apps: Record<string, AppRowStatus>;
  whatsappLinked: boolean;
}

export async function getProgress(db: Database, userId: string): Promise<Progress | null> {
  return withUser(db, userId, async (tx) => {
    const [u] = await tx.select().from(schema.users).where(eq(schema.users.id, userId));
    if (!u) return null;
    const [ident] = await tx
      .select({ email: schema.authIdentities.email })
      .from(schema.authIdentities)
      .where(eq(schema.authIdentities.userId, userId))
      .limit(1);
    const plans = await tx
      .select()
      .from(schema.aiPlans)
      .where(and(eq(schema.aiPlans.ownerUserId, userId), eq(schema.aiPlans.status, "connected")));
    const accounts = await tx
      .select()
      .from(schema.connectedAccounts)
      .where(eq(schema.connectedAccounts.userId, userId));
    const [wa] = await tx
      .select({ id: schema.channelIdentities.id })
      .from(schema.channelIdentities)
      .where(
        and(
          eq(schema.channelIdentities.userId, userId),
          eq(schema.channelIdentities.channel, "whatsapp"),
          isNotNull(schema.channelIdentities.verifiedAt),
        ),
      )
      .limit(1);
    const apps: Record<string, AppRowStatus> = {};
    for (const a of accounts) {
      if (a.provider !== "composio" || !a.toolkit) continue;
      const prev = apps[a.toolkit];
      if (!prev || RANK[a.status] < RANK[prev]) apps[a.toolkit] = a.status;
    }
    return {
      userId,
      displayName: u.displayName,
      email: ident?.email ?? null,
      status: u.status,
      step: u.onboardingStep,
      plans: plans
        .map((p) => ({ provider: p.provider, planType: p.planType, shared: p.sharedWithHousehold }))
        .toSorted((a, b) => a.provider.localeCompare(b.provider)),
      apps,
      whatsappLinked: Boolean(wa),
    };
  });
}

/** Where a signed-in person belongs right now (resume where they left off). */
export function pathFor(p: Pick<Progress, "status" | "step">): string {
  if (p.status !== "onboarding" || p.step === null) return "/onboarding/done";
  return {
    plan: "/onboarding/ai",
    apps: "/onboarding/apps",
    whatsapp: "/onboarding/whatsapp",
  }[p.step];
}

export type PlanOutcome =
  { kind: "connected"; planType: string | null } | { kind: "ineligible"; planType: string };

/**
 * The box reports a provider's CLI signed in (step 2). Records that plan as connected; a person
 * may connect Claude, ChatGPT or both. Plans that can't run Rift (Free, Go) are not recorded.
 */
export async function recordConnectedPlan(
  db: Database,
  userId: string,
  provider: Provider,
  planType: string | null,
): Promise<PlanOutcome> {
  if (!planEligible(planType)) return { kind: "ineligible", planType: planType ?? "" };
  await withUser(db, userId, async (tx) => {
    const [mine] = await tx
      .select({ id: schema.aiPlans.id })
      .from(schema.aiPlans)
      .where(
        and(
          eq(schema.aiPlans.ownerUserId, userId),
          eq(schema.aiPlans.provider, provider),
          ne(schema.aiPlans.status, "removed"),
        ),
      );
    const values = { status: "connected" as const, planType, signedInAt: new Date() };
    if (mine) await tx.update(schema.aiPlans).set(values).where(eq(schema.aiPlans.id, mine.id));
    else
      await tx
        .insert(schema.aiPlans)
        .values({ id: uuidv7(), ownerUserId: userId, provider, ...values });
  });
  return { kind: "connected", planType };
}

/**
 * "Continue" on step 2: needs at least one connected plan. The household-sharing choice (off by
 * default) applies to every plan the person connected.
 */
export async function finishPlanStep(
  db: Database,
  userId: string,
  share: boolean,
): Promise<boolean> {
  return withUser(db, userId, async (tx) => {
    const plans = await tx
      .select({ id: schema.aiPlans.id })
      .from(schema.aiPlans)
      .where(and(eq(schema.aiPlans.ownerUserId, userId), eq(schema.aiPlans.status, "connected")));
    if (plans.length === 0) return false;
    const householdId = share ? await ensureMyHousehold(tx) : undefined;
    for (const plan of plans) {
      await tx
        .update(schema.aiPlans)
        .set(share ? { sharedWithHousehold: true, householdId } : { sharedWithHousehold: false })
        .where(eq(schema.aiPlans.id, plan.id));
    }
    await advance(tx, userId, "plan", "apps");
    return true;
  });
}

type Tx = Parameters<Parameters<typeof withUser>[2]>[0];

async function advance(tx: Tx, userId: string, from: Step, to: Step): Promise<void> {
  await tx
    .update(schema.users)
    .set({ onboardingStep: to })
    .where(and(eq(schema.users.id, userId), eq(schema.users.onboardingStep, from)));
}

/**
 * An app connected through Composio (step 3, ADR-0019): records Composio's connected account id
 * and toolkit for this user. No token: Composio holds it.
 */
export async function recordAppConnection(
  db: Database,
  userId: string,
  input: { toolkit: string; externalAccountId: string; status: AppRowStatus },
): Promise<void> {
  await withUser(db, userId, async (tx) => {
    const [existing] = await tx
      .select({ id: schema.connectedAccounts.id })
      .from(schema.connectedAccounts)
      .where(
        and(
          eq(schema.connectedAccounts.userId, userId),
          eq(schema.connectedAccounts.provider, "composio"),
          eq(schema.connectedAccounts.providerAccountId, input.externalAccountId),
        ),
      );
    if (existing) {
      await tx
        .update(schema.connectedAccounts)
        .set({ status: input.status, toolkit: input.toolkit })
        .where(eq(schema.connectedAccounts.id, existing.id));
      return;
    }
    await tx.insert(schema.connectedAccounts).values({
      id: uuidv7(),
      userId,
      provider: "composio",
      providerAccountId: input.externalAccountId,
      externalAccountId: input.externalAccountId,
      toolkit: input.toolkit,
      scopes: [],
      status: input.status,
    });
  });
}

/**
 * Applies Composio's live statuses to this user's rows (connected / needs reconnect / revoked),
 * and adopts accounts that became active after the person came back (a connection can finish a
 * moment after Composio's redirect). Only toolkits in `toolkits` (the catalog) are adopted.
 */
export async function syncAppStatuses(
  db: Database,
  userId: string,
  live: ReadonlyMap<string, { toolkit: string; status: AppRowStatus | "pending" }>,
  toolkits: ReadonlySet<string>,
): Promise<void> {
  if (live.size === 0) return;
  const known = await withUser(db, userId, async (tx) => {
    const rows = await tx
      .select({ id: schema.connectedAccounts.id, ext: schema.connectedAccounts.externalAccountId })
      .from(schema.connectedAccounts)
      .where(
        and(
          eq(schema.connectedAccounts.userId, userId),
          eq(schema.connectedAccounts.provider, "composio"),
          inArray(schema.connectedAccounts.externalAccountId, [...live.keys()]),
        ),
      );
    for (const row of rows) {
      const s = row.ext ? live.get(row.ext)?.status : undefined;
      if (s && s !== "pending")
        await tx
          .update(schema.connectedAccounts)
          .set({ status: s })
          .where(eq(schema.connectedAccounts.id, row.id));
    }
    return new Set(rows.map((r) => r.ext));
  });
  for (const [externalAccountId, a] of live) {
    if (!known.has(externalAccountId) && a.status === "ok" && toolkits.has(a.toolkit))
      await recordAppConnection(db, userId, {
        toolkit: a.toolkit,
        externalAccountId,
        status: "ok",
      });
  }
}

/** "Continue" or "Skip for now" on step 3. */
export async function finishAppsStep(db: Database, userId: string): Promise<void> {
  await withUser(db, userId, (tx) => advance(tx, userId, "apps", "whatsapp"));
}

export const LINK_CODE_TTL_SECONDS = 15 * 60;

/** Step 4: a fresh reverse-OTP code; the previous one is retired. Shown once, stored hashed. */
export async function issueWhatsAppCode(
  db: Database,
  userId: string,
  key: string,
): Promise<{ code: string; expiresAt: number }> {
  const code = generateLinkCode();
  const normalized = normalizeLinkCode(code);
  if (!normalized) throw new Error("generateLinkCode produced an invalid code");
  await withUser(db, userId, (tx) =>
    issueLinkCode(tx, {
      id: uuidv7(),
      codeHash: hashCode(normalized, key),
      ttlSeconds: LINK_CODE_TTL_SECONDS,
    }),
  );
  return { code, expiresAt: Date.now() + LINK_CODE_TTL_SECONDS * 1000 };
}

export function whatsAppMessage(code: string): string {
  return `Hi Rift! My code is ${code}`;
}

/**
 * The simulator person who plays this user (development only): first name plus a short id, so
 * two people called Maya don't share one fake phone.
 */
export function simPersonName(displayName: string | null, userId: string): string {
  return `${displayName?.split(" ")[0] ?? "Person"} ${userId.slice(-4)}`;
}

/** wa.me link, or the simulator's wa.me-style link in development. */
export function whatsAppLink(input: {
  riftNumber: string;
  text?: string;
  simUrl: string | null;
  simName?: string | null;
}): string {
  const digits = input.riftNumber.replace(/\D/g, "");
  if (input.simUrl) {
    const p = new URLSearchParams({ phone: digits });
    if (input.simName) p.set("as", input.simName);
    if (input.text) p.set("text", input.text);
    return `${input.simUrl}/?${p.toString()}`;
  }
  return input.text
    ? `https://wa.me/${digits}?text=${encodeURIComponent(input.text)}`
    : `https://wa.me/${digits}`;
}
