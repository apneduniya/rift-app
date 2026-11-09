import { generateLinkCode, linkCodeMessage, normalizeLinkCode, uuidv7 } from "@rift/core";
import {
  type ChatStyle,
  type Database,
  ensureMyHousehold,
  hashCode,
  hitRateLimit,
  issueLinkCode,
  type MemberColour,
  myLinkFailure,
  queueProfileScan,
  resolveAuthIdentity,
  schema,
  setHouseholdName,
  signInIdentity,
  type SignInOutcome,
  touchWebSession,
  withSystem,
  withUser,
} from "@rift/db";
import { and, eq, inArray, isNotNull, isNull, ne } from "drizzle-orm";
import { planEligible, type Provider } from "./box";
import { randomToken, sha256 } from "./seal";
import {
  currentStep,
  landingPath as stepLanding,
  nextStep,
  pathFor as stepPath,
  type Role,
  type Step,
} from "./steps";

/**
 * Otie sign-up (ADR-0015 as built 2026-10-17) as plain functions over the database, so they can
 * be tested without Next.js. The steps per role are in `steps.ts`. Every user-scoped query runs
 * inside `withUser` (RLS); the only cross-user lookups are the SECURITY DEFINER entry points in
 * @rift/db.
 */

export type { Step } from "./steps";

/** A display name from a sign-in: trimmed, 1–40 characters, no control characters. */
export function cleanName(input: string): string | null {
  const name = input.replace(/\p{C}/gu, "").replace(/\s+/g, " ").trim();
  return name.length >= 1 && name.length <= 40 ? name : null;
}

/**
 * Email addresses are compared trimmed and lower-cased, nothing more. Gmail ignores dots and
 * "+tags", but other providers don't: there `a.b@` and `ab@` (or `a+x@`) can be different
 * people, so stripping them would let one person sign in to another's account.
 */
export function normalizeEmail(input: string): string | null {
  const e = input.trim().toLowerCase();
  return e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : null;
}

export type SignInProvider = "google" | "microsoft" | "email";

/**
 * A finished Google or Microsoft sign-in. `emailVerified` only where the provider vouches for the
 * address (Google: verified Gmail or Workspace; Microsoft: `xms_edov`), so it may link accounts.
 */
export interface SignInIdentity {
  provider: SignInProvider;
  subject: string;
  email: string;
  emailVerified: boolean;
}

export type SignInResult = { kind: SignInOutcome; userId: string };

/**
 * Sign-in finished — one account per person. A known identity signs in; a new identity whose
 * verified address an account already has joins that account ("linked"); anything else creates
 * the account (status onboarding, first step WhatsApp). An unverified address never links and is
 * never claimed. Null if the account was deleted.
 */
export async function signIn(
  db: Database,
  identity: SignInIdentity,
  name: string | null,
): Promise<SignInResult | null> {
  const email = normalizeEmail(identity.email) ?? identity.email.trim().toLowerCase();
  const r = await withSystem(db, (tx) =>
    signInIdentity(tx, {
      provider: identity.provider,
      subject: identity.subject,
      email,
      emailVerified: identity.emailVerified,
      newUserId: uuidv7(),
      identityId: uuidv7(),
      displayName: name,
    }),
  );
  return r ? { kind: r.outcome, userId: r.userId } : null;
}

/** Is this Google or Microsoft account already someone's sign-in? */
export async function knownAccount(
  db: Database,
  provider: SignInProvider,
  subject: string,
): Promise<boolean> {
  return (await withSystem(db, (tx) => resolveAuthIdentity(tx, provider, subject))) !== null;
}

/**
 * Sign-in rate limits (per keyed hash of the IP; fixed windows in Postgres). Generous enough for a
 * family sharing one IP, tight enough to stop abuse. `inviteAsk`: "Ask for a new invitation".
 */
export const RATE_LIMITS = {
  /** Email sign-in codes sent per IP (the database also limits codes per address). */
  codeSendIp: { windowSeconds: 15 * 60, max: 10 },
  /** Code checks per IP and per address (each code also dies after 5 wrong tries). */
  codeVerifyIp: { windowSeconds: 15 * 60, max: 30 },
  codeVerifyEmail: { windowSeconds: 60 * 60, max: 15 },
  /** Google or Microsoft sign-in completions per IP. */
  oauthIp: { windowSeconds: 15 * 60, max: 30 },
  /** Opening invite links and asking for new ones, per IP. */
  inviteIp: { windowSeconds: 15 * 60, max: 30 },
} as const;

export async function allowAttempt(
  db: Database,
  key: string,
  limit: keyof typeof RATE_LIMITS,
  value: string,
): Promise<boolean> {
  const { windowSeconds, max } = RATE_LIMITS[limit];
  const bucket = `${limit}:${hashCode(`rate:${limit}:${value}`, key)}`;
  return withSystem(db, (tx) => hitRateLimit(tx, bucket, windowSeconds, max));
}

/**
 * Session lifetime: absolute 7 days from sign-in, and ended after 24 hours without use. The
 * portal only does setup and family controls; signing in again is one tap.
 */
export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
export const SESSION_IDLE_SECONDS = 24 * 60 * 60;

/** A new portal session (always a fresh random token); returns the cookie token (only its hash is stored). */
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
  return withSystem(db, (tx) => touchWebSession(tx, sha256(token), SESSION_IDLE_SECONDS));
}

/** Revokes this session (sign out) or all of the user's sessions (sign out everywhere). */
export async function revokeSession(
  db: Database,
  token: string,
  scope: "this" | "everywhere" = "this",
): Promise<string | null> {
  const userId = await sessionUser(db, token);
  if (!userId) return null;
  await withUser(db, userId, async (tx) => {
    const S = schema.webSessions;
    await tx
      .update(S)
      .set({ revokedAt: new Date() })
      .where(
        scope === "this"
          ? eq(S.tokenHash, sha256(token))
          : and(eq(S.userId, userId), isNull(S.revokedAt)),
      );
    await audit(tx, userId, "auth.sign_out", { scope });
  });
  return userId;
}

type AuditType =
  | "auth.sign_out"
  | "account.export_requested"
  | "account.deletion_requested"
  | "email.reminders_off";

/** The user's own audit log (append-only; never an address, code or token). */
async function audit(
  tx: Tx,
  userId: string,
  type: AuditType,
  data: Record<string, string> = {},
): Promise<void> {
  await tx.insert(schema.auditEvents).values({ id: uuidv7(), userId, actor: "user", type, data });
}

/**
 * "Download my data" (ADR-0015 §8, first cut): the account, its sign-in methods, family role,
 * connected AI plans and apps (no tokens — Otie never holds them here) and WhatsApp link. Memory
 * is reviewed and exported in chat (ADR-0011: portal memory is import-only).
 */
export async function exportMyData(db: Database, userId: string): Promise<Record<string, unknown>> {
  return withUser(db, userId, async (tx) => {
    const [u] = await tx.select().from(schema.users).where(eq(schema.users.id, userId));
    const identities = await tx
      .select({
        provider: schema.authIdentities.provider,
        email: schema.authIdentities.email,
        createdAt: schema.authIdentities.createdAt,
      })
      .from(schema.authIdentities)
      .where(eq(schema.authIdentities.userId, userId));
    const [member] = await tx
      .select({
        role: schema.householdMembers.role,
        colour: schema.householdMembers.colour,
        style: schema.householdMembers.style,
        joinedAt: schema.householdMembers.joinedAt,
      })
      .from(schema.householdMembers)
      .where(eq(schema.householdMembers.userId, userId));
    const plans = await tx
      .select({
        provider: schema.aiPlans.provider,
        planType: schema.aiPlans.planType,
        status: schema.aiPlans.status,
        shared: schema.aiPlans.sharedWithHousehold,
      })
      .from(schema.aiPlans)
      .where(eq(schema.aiPlans.ownerUserId, userId));
    const apps = await tx
      .select({
        toolkit: schema.connectedAccounts.toolkit,
        status: schema.connectedAccounts.status,
        createdAt: schema.connectedAccounts.createdAt,
      })
      .from(schema.connectedAccounts)
      .where(eq(schema.connectedAccounts.userId, userId));
    const channels = await tx
      .select({
        channel: schema.channelIdentities.channel,
        number: schema.channelIdentities.externalId,
        verifiedAt: schema.channelIdentities.verifiedAt,
      })
      .from(schema.channelIdentities)
      .where(eq(schema.channelIdentities.userId, userId));
    await audit(tx, userId, "account.export_requested");
    return {
      exportedAt: new Date().toISOString(),
      account: u
        ? {
            id: u.id,
            name: u.displayName,
            timeZone: u.timeZone,
            locale: u.locale,
            status: u.status,
            createdAt: u.createdAt,
          }
        : null,
      signInMethods: identities,
      family: member ?? null,
      aiPlans: plans,
      apps,
      chat: channels,
      memory: "Ask Otie in WhatsApp to show or export what it remembers.",
    };
  });
}

export type AppRowStatus = "ok" | "needs_reauth" | "revoked";
const RANK: Record<AppRowStatus, number> = { ok: 0, needs_reauth: 1, revoked: 2 };

export interface ConnectedPlan {
  provider: Provider;
  planType: string | null;
  shared: boolean;
}

export interface SignInMethod {
  provider: "google" | "email" | "microsoft";
  email: string;
}

export interface Membership {
  memberId: string;
  householdId: string;
  householdName: string | null;
  role: Role;
  colour: MemberColour | null;
  style: ChatStyle | null;
  dailySummary: boolean;
}

export interface Progress {
  userId: string;
  displayName: string | null;
  email: string | null;
  /** How this person can sign in (Google and/or Microsoft). */
  signInMethods: SignInMethod[];
  status: "onboarding" | "active" | "paused" | "deleted";
  step: Step | null;
  /** Their place in a family; null until they start one or join one. */
  member: Membership | null;
  role: Role | null;
  plans: ConnectedPlan[];
  /**
   * Connected plans someone else shares with this person's family (ADR-0005: a member without a
   * plan of their own uses the family's). Their own plans go first for their turns.
   */
  familyPlans: Array<Pick<ConnectedPlan, "provider" | "planType">>;
  /** Apps connected through Composio, by toolkit slug (best status if several accounts). */
  apps: Record<string, AppRowStatus>;
  whatsappLinked: boolean;
}

export async function getProgress(db: Database, userId: string): Promise<Progress | null> {
  return withUser(db, userId, async (tx) => {
    const [u] = await tx.select().from(schema.users).where(eq(schema.users.id, userId));
    if (!u) return null;
    const identities = await tx
      .select({ provider: schema.authIdentities.provider, email: schema.authIdentities.email })
      .from(schema.authIdentities)
      .where(eq(schema.authIdentities.userId, userId))
      .orderBy(schema.authIdentities.createdAt);
    const [m] = await tx
      .select({ member: schema.householdMembers, householdName: schema.households.name })
      .from(schema.householdMembers)
      .innerJoin(schema.households, eq(schema.households.id, schema.householdMembers.householdId))
      .where(eq(schema.householdMembers.userId, userId));
    const plans = await tx
      .select()
      .from(schema.aiPlans)
      .where(and(eq(schema.aiPlans.ownerUserId, userId), eq(schema.aiPlans.status, "connected")));
    const familyPlans = await familyPlansOf(tx, userId);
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
    const member: Membership | null = m
      ? {
          memberId: m.member.id,
          householdId: m.member.householdId,
          householdName: m.householdName,
          role: m.member.role,
          colour: m.member.colour,
          style: m.member.style,
          dailySummary: m.member.dailySummary,
        }
      : null;
    return {
      userId,
      displayName: u.displayName,
      email: identities[0]?.email ?? null,
      signInMethods: identities,
      status: u.status,
      step: u.onboardingStep,
      member,
      role: member?.role ?? null,
      plans: plans
        .map((p) => ({ provider: p.provider, planType: p.planType, shared: p.sharedWithHousehold }))
        .toSorted((a, b) => a.provider.localeCompare(b.provider)),
      familyPlans,
      apps,
      whatsappLinked: Boolean(wa),
    };
  });
}

/** Where a signed-in person belongs right now (resume where they left off). */
export function pathFor(p: Pick<Progress, "status" | "step" | "role">): string {
  return stepPath(p);
}

/** Where signing in lands: their current step while setting up, else Home. */
export function landingPath(p: Pick<Progress, "status" | "step" | "role">): string {
  return stepLanding(p);
}

type Tx = Parameters<Parameters<typeof withUser>[2]>[0];

/**
 * Moves the person past `from` (only if they are there): to the next step for their role, or,
 * after the last one, sign-up is complete (status active). "There" is the step their saved one
 * resolves to (`currentStep`): after a role change the saved step can be one the new role doesn't
 * have, and the page they were sent to must still move them on (review bot on #38).
 */
async function advance(tx: Tx, userId: string, from: Step): Promise<void> {
  const [m] = await tx
    .select({ role: schema.householdMembers.role })
    .from(schema.householdMembers)
    .where(eq(schema.householdMembers.userId, userId));
  const role = m?.role ?? null;
  const [u] = await tx
    .select({ status: schema.users.status, step: schema.users.onboardingStep })
    .from(schema.users)
    .where(eq(schema.users.id, userId))
    .for("update");
  if (!u || u.status !== "onboarding" || u.step === null) return;
  if (currentStep({ status: u.status, step: u.step, role }) !== from) return;
  const to = nextStep(role, from);
  await tx
    .update(schema.users)
    .set(
      to
        ? { onboardingStep: to, onboardingActivityAt: new Date() }
        : { onboardingStep: null, status: "active", onboardingActivityAt: new Date() },
    )
    .where(
      and(
        eq(schema.users.id, userId),
        eq(schema.users.status, "onboarding"),
        eq(schema.users.onboardingStep, u.step),
      ),
    );
}

/** Setup activity: setup reminder emails count from the last one. */
async function touchOnboarding(tx: Tx, userId: string): Promise<void> {
  await tx
    .update(schema.users)
    .set({ onboardingActivityAt: new Date() })
    .where(and(eq(schema.users.id, userId), eq(schema.users.status, "onboarding")));
}

/**
 * The parent who starts a family (not someone joining through an invite) gets their family at
 * sign-in, as its admin. Idempotent.
 */
export async function startMyFamily(db: Database, userId: string): Promise<string> {
  return withUser(db, userId, (tx) => ensureMyHousehold(tx));
}

export const LINK_CODE_TTL_SECONDS = 15 * 60;

/** Step 2: a fresh reverse-OTP code; the previous one is retired. Shown once, stored hashed. */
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

/** "Hi Otie, link my family. Code OT-K7QM-4F2X" — the message the person sends. */
export function whatsAppMessage(code: string): string {
  return linkCodeMessage(code);
}

export type WhatsAppState =
  { linked: true } | { linked: false; failure: "expired" | "taken" | null };

/**
 * Step 2, polled by the page: once the gateway has bound the number, the person moves on (also
 * when they come back later with the tab closed). Otherwise why the last code failed, if it did.
 */
export async function settleWhatsAppStep(db: Database, userId: string): Promise<WhatsAppState> {
  return withUser(db, userId, async (tx) => {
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
    if (wa) {
      await advance(tx, userId, "whatsapp");
      return { linked: true };
    }
    return { linked: false, failure: await myLinkFailure(tx) };
  });
}

/** Toolkits that count as "mail and calendars" for the accounts step. */
export const MAIL_CALENDAR_TOOLKITS: ReadonlySet<string> = new Set([
  "gmail",
  "googlecalendar",
  "outlook",
]);

/** "Continue" on step 3: at least one mail or calendar account connected. */
export async function finishAccountsStep(db: Database, userId: string): Promise<boolean> {
  return withUser(db, userId, async (tx) => {
    const rows = await tx
      .select({ id: schema.connectedAccounts.id })
      .from(schema.connectedAccounts)
      .where(
        and(
          eq(schema.connectedAccounts.userId, userId),
          eq(schema.connectedAccounts.status, "ok"),
          inArray(schema.connectedAccounts.toolkit, [...MAIL_CALENDAR_TOOLKITS]),
        ),
      )
      .limit(1);
    if (rows.length === 0) return false;
    await advance(tx, userId, "accounts");
    // The profile scan of their own mail and calendars (ADR-0023): the worker starts it once
    // they have their own AI plan, the next step.
    await queueProfileScan(tx, { id: uuidv7(), userId });
    return true;
  });
}

export type PlanOutcome =
  { kind: "connected"; planType: string | null } | { kind: "ineligible"; planType: string };

/**
 * The box reports a provider's CLI signed in. Records that plan as connected; a person may connect
 * Claude, ChatGPT or both. Plans that can't run Otie (Free, Go) are not recorded.
 */
export async function recordConnectedPlan(
  db: Database,
  userId: string,
  provider: Provider,
  planType: string | null,
): Promise<PlanOutcome> {
  if (!planEligible(planType)) return { kind: "ineligible", planType: planType ?? "" };
  await withUser(db, userId, async (tx) => {
    await touchOnboarding(tx, userId);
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
 * Anyone who signs in may connect a plan of their own, children included (ADR-0005, Accepted):
 * it then goes first for their own turns. Only a parent's plan can be shared (`maySharePlan`).
 * A child profile has no account, so it never connects anything.
 */
export function mayConnectOwnPlan(role: Role | null): boolean {
  return role !== "child_profile";
}

/** Only the parents who run the family may share their plan with it (ADR-0005, 2026-10-17). */
export function maySharePlan(role: Role | null): boolean {
  return role === "admin" || role === "co_admin";
}

/**
 * Connected plans that someone else in the person's family shares with it. RLS shows a member
 * only their own plans and the ones shared with their family.
 */
async function familyPlansOf(
  tx: Tx,
  userId: string,
): Promise<Array<Pick<ConnectedPlan, "provider" | "planType">>> {
  const rows = await tx
    .select({ provider: schema.aiPlans.provider, planType: schema.aiPlans.planType })
    .from(schema.aiPlans)
    .where(
      and(
        ne(schema.aiPlans.ownerUserId, userId),
        eq(schema.aiPlans.sharedWithHousehold, true),
        eq(schema.aiPlans.status, "connected"),
      ),
    );
  return rows.toSorted((a, b) => a.provider.localeCompare(b.provider));
}

/**
 * "Continue" on the AI step: needs a connected plan of their own, or one their family shares
 * (ADR-0005: a member without a plan of their own uses the family's; OT-057). "Share with my
 * family" (off by default, parents only) applies to every plan the person connected.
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
    if (plans.length === 0 && (await familyPlansOf(tx, userId)).length === 0) return false;
    const [m] = await tx
      .select({
        householdId: schema.householdMembers.householdId,
        role: schema.householdMembers.role,
      })
      .from(schema.householdMembers)
      .where(eq(schema.householdMembers.userId, userId));
    const sharing = share && m && maySharePlan(m.role);
    for (const plan of plans) {
      await tx
        .update(schema.aiPlans)
        .set(
          sharing
            ? { sharedWithHousehold: true, householdId: m.householdId }
            : { sharedWithHousehold: false },
        )
        .where(eq(schema.aiPlans.id, plan.id));
    }
    await advance(tx, userId, "ai");
    return true;
  });
}

/** Steps without data of their own yet ("What I learned", the sharing review, school logins). */
export async function finishSimpleStep(
  db: Database,
  userId: string,
  step: "profile" | "sharing" | "school",
): Promise<void> {
  await withUser(db, userId, (tx) => advance(tx, userId, step));
}

export const STYLES_FOR: Record<"parent" | "child", readonly ChatStyle[]> = {
  parent: ["direct", "warm", "playful"],
  child: ["direct", "study_buddy", "playful"],
};

export type PersonalityResult = { ok: true } | { ok: false; error: "colour_taken" | "invalid" };

/**
 * How Otie talks to this person and their colour on the family calendar (Flow A step 6, Flow C
 * step 4). Each person's own choice; a colour someone else in the family has is refused. Moves
 * on from the personality step when they are there.
 */
export async function savePersonality(
  db: Database,
  userId: string,
  input: { style: ChatStyle; colour: MemberColour },
): Promise<PersonalityResult> {
  try {
    return await withUser(db, userId, async (tx) => {
      const [m] = await tx
        .select({ role: schema.householdMembers.role })
        .from(schema.householdMembers)
        .where(eq(schema.householdMembers.userId, userId));
      if (!m) return { ok: false, error: "invalid" } as const;
      const allowed = STYLES_FOR[m.role === "child" ? "child" : "parent"];
      if (!allowed.includes(input.style)) return { ok: false, error: "invalid" } as const;
      await tx
        .update(schema.householdMembers)
        .set({ style: input.style, colour: input.colour })
        .where(eq(schema.householdMembers.userId, userId));
      await advance(tx, userId, "personality");
      return { ok: true } as const;
    });
  } catch (error) {
    if (pgCode(error) === "23505") return { ok: false, error: "colour_taken" };
    throw error;
  }
}

/** The family step: its name (optional), then on to school logins. */
export async function finishFamilyStep(
  db: Database,
  userId: string,
  familyName: string | null,
): Promise<void> {
  await withUser(db, userId, async (tx) => {
    if (familyName !== null) await setHouseholdName(tx, familyName);
    await advance(tx, userId, "family");
  });
}

/** The 6pm summary in this person's chat (on by default). */
export async function setDailySummary(db: Database, userId: string, on: boolean): Promise<void> {
  await withUser(db, userId, (tx) =>
    tx
      .update(schema.householdMembers)
      .set({ dailySummary: on })
      .where(eq(schema.householdMembers.userId, userId)),
  );
}

/** The Postgres error code under drizzle's wrapper ("23505" for a unique violation). */
export function pgCode(error: unknown): string | null {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  const code = (cause as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : null;
}

/**
 * An app connected through Composio (ADR-0019): records Composio's connected account id and
 * toolkit for this user. No token: Composio holds it.
 */
export async function recordAppConnection(
  db: Database,
  userId: string,
  input: { toolkit: string; externalAccountId: string; status: AppRowStatus },
): Promise<void> {
  await withUser(db, userId, async (tx) => {
    await touchOnboarding(tx, userId);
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

/** wa.me share link with no number: the person picks who to send it to (an invite link). */
export function whatsAppShareLink(text: string): string {
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}

const PROVIDER_NAME: Record<SignInMethod["provider"], string> = {
  google: "Google",
  microsoft: "Microsoft",
  email: "an emailed code",
};

/** "You sign in with Google (maya@gmail.com) or Microsoft (maya@example.com)." */
export function describeSignIn(methods: readonly SignInMethod[]): string | null {
  const parts = methods.map((m) =>
    m.provider === "email" ? null : `${PROVIDER_NAME[m.provider]} (${m.email})`,
  );
  const shown = parts.filter((p): p is string => p !== null);
  if (shown.length === 0) return null;
  return `You sign in with ${shown.join(" or ")}.`;
}

/** Browser-detected zone: replaces the default or a phone-number guess, never one the person set. */
export async function setBrowserTimeZone(
  db: Database,
  userId: string,
  zone: string,
): Promise<void> {
  await withUser(db, userId, (tx) =>
    tx
      .update(schema.users)
      .set({ timeZone: zone, timeZoneSource: "browser" })
      .where(
        and(
          eq(schema.users.id, userId),
          inArray(schema.users.timeZoneSource, ["default", "phone"]),
        ),
      ),
  );
}
