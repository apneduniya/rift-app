import { uuidv7 } from "@rift/core";
import {
  askInviteRenewal,
  createHouseholdInvite,
  type Database,
  handOverFamily,
  householdInvitePreview,
  type InvitePreview,
  type InviteRole,
  leaveFamilyPreview,
  type LeaveOutcome,
  type LeavePreview,
  leaveMyFamily,
  type MemberColour,
  type MemberRole,
  myFamily,
  redeemHouseholdInvite,
  type RedeemOutcome,
  removalPlanEffects,
  removeHouseholdMember,
  resendHouseholdInvite,
  revokeHouseholdInvite,
  saveChildProfile,
  schema,
  setMemberRole,
  type SettableRole,
  withSystem,
  withUser,
} from "@rift/db";
import { desc, eq } from "drizzle-orm";
import { randomToken, sha256 } from "./seal";

/**
 * Families and invites (ADR-0021) as plain functions over the database. Invite tokens are 256
 * random bits, shown once (in the link) and stored only as SHA-256; every rule — who may invite,
 * single use, 7 days, revocation, one family per person, the family cap, who may change whose
 * role (ADR-0035) — is enforced in the database.
 */

export const INVITE_TTL_SECONDS = 7 * 24 * 60 * 60;

export const inviteTokenHash = (token: string): string => sha256(token);

/** A plausible invite token from a URL (base64url, 43 characters for 32 bytes). */
export function cleanInviteToken(input: string): string | null {
  return /^[A-Za-z0-9_-]{43}$/.test(input) ? input : null;
}

export function joinUrl(publicUrl: string, token: string): string {
  return `${publicUrl}/join/${token}`;
}

/** A new invite; returns its id and the token for the link (shown once, never stored). */
export async function inviteMember(
  db: Database,
  userId: string,
  input: { role: InviteRole; name: string; memberId?: string | null },
): Promise<{ id: string; token: string }> {
  const token = randomToken(32);
  const id = uuidv7();
  await withUser(db, userId, (tx) =>
    createHouseholdInvite(tx, {
      id,
      tokenHash: inviteTokenHash(token),
      role: input.role,
      inviteeName: input.name,
      memberId: input.memberId ?? null,
      ttlSeconds: INVITE_TTL_SECONDS,
    }),
  );
  return { id, token };
}

/** A new link for an unused invite; the old link stops working. Null if it can't be resent. */
export async function resendInvite(
  db: Database,
  userId: string,
  inviteId: string,
): Promise<{ id: string; token: string } | null> {
  const token = randomToken(32);
  const id = uuidv7();
  const ok = await withUser(db, userId, (tx) =>
    resendHouseholdInvite(tx, {
      id: inviteId,
      newId: id,
      newTokenHash: inviteTokenHash(token),
      ttlSeconds: INVITE_TTL_SECONDS,
    }),
  );
  return ok ? { id, token } : null;
}

export async function revokeInvite(db: Database, userId: string, inviteId: string) {
  return withUser(db, userId, (tx) => revokeHouseholdInvite(tx, inviteId));
}

/**
 * Remove a member: the same database path as leaving (ADR-0021 as built). `boxId`: the household
 * box whose sign-in removal was queued; the caller asks the box manager to do it.
 */
export async function removeMember(
  db: Database,
  userId: string,
  memberId: string,
): Promise<{ ok: boolean; boxId: string | null }> {
  return withUser(db, userId, (tx) => removeHouseholdMember(tx, memberId));
}

/** Make someone a co-admin, an adult or a child (ADR-0035); the database decides who may. */
export async function changeRole(
  db: Database,
  userId: string,
  memberId: string,
  role: SettableRole,
): Promise<void> {
  await withUser(db, userId, (tx) => setMemberRole(tx, memberId, role));
}

/** The owner makes a co-admin the owner, and stays on as a co-admin. */
export async function handOver(db: Database, userId: string, memberId: string): Promise<void> {
  await withUser(db, userId, (tx) => handOverFamily(tx, memberId));
}

/** What leaving would do, for the confirm screen. Null when the person is in no family. */
export async function leavePreview(db: Database, userId: string): Promise<LeavePreview | null> {
  return withUser(db, userId, (tx) => leaveFamilyPreview(tx));
}

/**
 * Leave the family; the owner names the co-admin to make the owner (or, alone, closes it). Every
 * rule is the database's. `boxId`: as for `removeMember`.
 */
export async function leaveFamily(
  db: Database,
  userId: string,
  newAdminMemberId: string | null,
): Promise<{ outcome: LeaveOutcome; boxId: string | null }> {
  return withUser(db, userId, (tx) => leaveMyFamily(tx, newAdminMemberId));
}

export async function saveProfile(
  db: Database,
  userId: string,
  input: {
    id?: string | null;
    name: string;
    age: number | null;
    schoolLevel: string | null;
    colour: MemberColour | null;
  },
): Promise<string> {
  const id = input.id ?? uuidv7();
  await withUser(db, userId, (tx) => saveChildProfile(tx, { ...input, id }));
  return id;
}

export interface FamilyMember {
  id: string;
  userId: string | null;
  name: string;
  role: MemberRole;
  colour: MemberColour | null;
  age: number | null;
  schoolLevel: string | null;
  /** Signed up and linked (a child profile is always "profile"). */
  status: "active" | "setting_up" | "profile";
  isMe: boolean;
  /** Removing them: how many would lose their AI plan, and whether you would (parents only). */
  planRelying: number;
  iRelyOnPlan: boolean;
}

export interface FamilyInvite {
  id: string;
  name: string;
  role: InviteRole;
  forProfile: boolean;
  status: "pending" | "expired";
  expiresAt: Date;
}

export interface Family {
  householdId: string;
  name: string | null;
  myRole: MemberRole;
  members: FamilyMember[];
  /** Open invites (pending or expired, not used, revoked or replaced); parents only. */
  invites: FamilyInvite[];
  /** The viewer's time zone, for the dates shown. */
  timeZone: string;
}

/**
 * The family as this person may see it: members with role and colour for everyone; invites for
 * the owner and co-admins only (RLS). Other members' names come from their membership, never
 * from reading their account.
 */
export async function getFamily(db: Database, userId: string): Promise<Family | null> {
  return withUser(db, userId, async (tx) => {
    const M = schema.householdMembers;
    const [me] = await tx.select().from(M).where(eq(M.userId, userId));
    if (!me) return null;
    const [h] = await tx
      .select({ name: schema.households.name })
      .from(schema.households)
      .where(eq(schema.households.id, me.householdId));
    const rows = await myFamily(tx);
    const effects = new Map((await removalPlanEffects(tx)).map((e) => [e.memberId, e]));
    const invites = await tx
      .select()
      .from(schema.householdInvites)
      .where(eq(schema.householdInvites.householdId, me.householdId))
      .orderBy(desc(schema.householdInvites.createdAt));
    const now = Date.now();
    const [u] = await tx
      .select({ timeZone: schema.users.timeZone })
      .from(schema.users)
      .where(eq(schema.users.id, userId));
    return {
      timeZone: u?.timeZone ?? "Asia/Singapore",
      householdId: me.householdId,
      name: h?.name ?? null,
      myRole: me.role,
      members: rows.map((r) => ({
        id: r.id,
        userId: r.userId,
        // No name yet (signed up with an emailed code): their role, until they add one.
        name:
          r.name ||
          (r.role === "admin"
            ? "Family owner"
            : r.role === "co_admin"
              ? "Co-admin"
              : "Family member"),
        role: r.role,
        colour: r.colour,
        age: r.age,
        schoolLevel: r.schoolLevel,
        status: r.role === "child_profile" ? "profile" : r.setUp ? "active" : "setting_up",
        isMe: r.userId === userId,
        planRelying: effects.get(r.id)?.relying ?? 0,
        iRelyOnPlan: effects.get(r.id)?.meRelying ?? false,
      })),
      invites: invites
        .filter((i) => !i.usedAt && !i.revokedAt && !i.replacedBy)
        .map((i) => ({
          id: i.id,
          name: i.inviteeName,
          role: i.role === "co_admin" || i.role === "adult" ? i.role : "child",
          forProfile: i.memberId !== null,
          status: i.expiresAt.getTime() > now ? "pending" : "expired",
          expiresAt: i.expiresAt,
        })),
    };
  });
}

/** The join page's view of an invite (anyone holding the link). */
export async function previewInvite(db: Database, token: string): Promise<InvitePreview | null> {
  return withSystem(db, (tx) => householdInvitePreview(tx, inviteTokenHash(token)));
}

/** Accept an invite as the signed-in person. */
export async function acceptInvite(
  db: Database,
  userId: string,
  token: string,
): Promise<RedeemOutcome> {
  const r = await withUser(db, userId, (tx) => redeemHouseholdInvite(tx, inviteTokenHash(token)));
  return r.outcome;
}

/** The WhatsApp message for E6, with its one choice (Flow E6 step 2). */
export function renewalMessage(inviteeName: string) {
  return {
    text: `${inviteeName} tried an invite that expired. Send a new link?`,
    choices: [
      { id: "send", label: "Send new link" },
      { id: "not-now", label: "Not now" },
    ],
  };
}

/**
 * Flow E6, step 1: "Ask for a new invitation" on an expired link. Tells the parent who sent it in
 * their own chat, once per invite. True when the message was queued.
 */
export async function askForNewInvite(db: Database, token: string): Promise<boolean> {
  const preview = await previewInvite(db, token);
  if (!preview || (preview.status !== "expired" && preview.status !== "revoked")) return false;
  return withSystem(db, (tx) =>
    askInviteRenewal(tx, {
      tokenHash: inviteTokenHash(token),
      outboxId: uuidv7(),
      payload: renewalMessage(preview.inviteeName),
    }),
  );
}

/** Role names as people read them; `admin` is the owner (ADR-0035). */
export function roleLabel(role: MemberRole): string {
  return {
    admin: "Owner",
    co_admin: "Co-admin",
    adult: "Adult",
    child: "Child · own chat",
    child_profile: "Child · profile you manage",
  }[role];
}
