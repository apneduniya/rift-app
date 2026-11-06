import { sql } from "drizzle-orm";
import type { Tx } from "./dal.js";

/**
 * Families (ADR-0021): typed wrappers over the `app_private` functions that change a family.
 * Functions marked "current user" run inside `withUser`; the rest are system entry points.
 */

/** `admin` is the family's owner (ADR-0035): the database keeps the name, people see "Owner". */
export type MemberRole = "admin" | "co_admin" | "adult" | "child" | "child_profile";
export type InviteRole = "co_admin" | "adult" | "child";
/** The roles a parent can give someone with an account (ADR-0035). */
export type SettableRole = InviteRole;
/** Parents: the owner and the co-admins (every "parents only" check). */
export const isParentRole = (role: MemberRole | null | undefined): boolean =>
  role === "admin" || role === "co_admin";
/** At most this many people with an account in a family (`app_private.family_max_accounts`). */
export const FAMILY_MAX_ACCOUNTS = 12;
export type MemberColour =
  "cinnamon" | "sage" | "coral" | "plum" | "sky" | "teal" | "gold" | "rose";
export type ChatStyle = "direct" | "warm" | "playful" | "study_buddy";

export const MEMBER_COLOURS: readonly MemberColour[] = [
  "cinnamon",
  "sage",
  "coral",
  "plum",
  "sky",
  "teal",
  "gold",
  "rose",
];

/** A refusal from a family function ("not_allowed", "family_full", "bad_member", …). */
export class FamilyError extends Error {
  constructor(readonly reason: string) {
    super(`family: ${reason}`);
    this.name = "FamilyError";
  }
}

/** Turns `RAISE EXCEPTION 'family: <reason>'` (wrapped by drizzle) into a `FamilyError`. */
async function family<T>(run: Promise<T>): Promise<T> {
  try {
    return await run;
  } catch (error) {
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
    const m = cause instanceof Error ? /family: (\w+)/.exec(cause.message) : null;
    if (m?.[1]) throw new FamilyError(m[1]);
    throw error;
  }
}

/** Current user: name the family. */
export async function setHouseholdName(tx: Tx, name: string | null): Promise<void> {
  await family(tx.execute(sql`select app_private.set_household_name(${name})`));
}

/** Current user (admin or co-admin): a new invite; the caller made the token and hashed it. */
export async function createHouseholdInvite(
  tx: Tx,
  input: {
    id: string;
    tokenHash: string;
    role: InviteRole;
    inviteeName: string;
    memberId: string | null;
    ttlSeconds: number;
  },
): Promise<void> {
  await family(
    tx.execute(
      sql`select app_private.create_household_invite(${input.id}::uuid, ${input.tokenHash}, ${input.role}::app.member_role, ${input.inviteeName}, ${input.memberId}::uuid, make_interval(secs => ${input.ttlSeconds}))`,
    ),
  );
}

export type InviteStatus = "valid" | "expired" | "revoked" | "used";

export interface InvitePreview {
  inviteId: string;
  householdName: string | null;
  inviterName: string | null;
  inviteeName: string;
  role: InviteRole;
  status: InviteStatus;
  memberNames: string[];
}

/** Anyone with the token: what the join page shows. Null for an unknown token. */
export async function householdInvitePreview(
  tx: Tx,
  tokenHash: string,
): Promise<InvitePreview | null> {
  const r = await tx.execute(sql`select * from app_private.household_invite_preview(${tokenHash})`);
  const row = r.rows[0];
  if (!row) return null;
  return {
    inviteId: row["invite_id"] as string,
    householdName: (row["household_name"] as string | null) ?? null,
    inviterName: (row["inviter_name"] as string | null) ?? null,
    inviteeName: row["invitee_name"] as string,
    role: row["role"] as InviteRole,
    status: row["status"] as InviteStatus,
    memberNames: ((row["member_names"] as string[] | null) ?? []).filter((n) => n.length > 0),
  };
}

export type RedeemOutcome =
  | "joined"
  | "already_member"
  | "used"
  | "revoked"
  | "expired"
  | "unknown"
  | "in_other_family"
  | "family_full";

/** Current user: accept an invite (one transaction, bound to the signed-in person). */
export async function redeemHouseholdInvite(
  tx: Tx,
  tokenHash: string,
): Promise<{ outcome: RedeemOutcome; householdId: string | null }> {
  const r = await tx.execute(sql`select * from app_private.redeem_household_invite(${tokenHash})`);
  const row = r.rows[0];
  return {
    outcome: (row?.["outcome"] as RedeemOutcome | undefined) ?? "unknown",
    householdId: (row?.["household_id"] as string | null | undefined) ?? null,
  };
}

/** Current user (admin or co-admin): revoke an unused invite. */
export async function revokeHouseholdInvite(tx: Tx, id: string): Promise<boolean> {
  const r = await family(
    tx.execute(sql`select app_private.revoke_household_invite(${id}::uuid) as ok`),
  );
  return r.rows[0]?.["ok"] === true;
}

/** Current user (admin or co-admin): a new link for an unused invite; the old one stops working. */
export async function resendHouseholdInvite(
  tx: Tx,
  input: { id: string; newId: string; newTokenHash: string; ttlSeconds: number },
): Promise<boolean> {
  const r = await family(
    tx.execute(
      sql`select app_private.resend_household_invite(${input.id}::uuid, ${input.newId}::uuid, ${input.newTokenHash}, make_interval(secs => ${input.ttlSeconds})) as ok`,
    ),
  );
  return r.rows[0]?.["ok"] === true;
}

/**
 * Flow E6: the expired link's "Ask for a new invitation". Queues `payload` to the parent who
 * invited them, once per invite. False if there is nothing to ask or nobody to ask.
 */
export async function askInviteRenewal(
  tx: Tx,
  input: { tokenHash: string; outboxId: string; payload: unknown },
): Promise<boolean> {
  const r = await tx.execute(
    sql`select app_private.ask_invite_renewal(${input.tokenHash}, ${input.outboxId}::uuid, ${JSON.stringify(input.payload)}::jsonb) as ok`,
  );
  return r.rows[0]?.["ok"] === true;
}

/**
 * Flow E6 (gateway): the parent's answer. Null when they have no open request. `renewed` only
 * when the new link was made; `full` when the family had no room for it (ADR-0035 cap).
 */
export async function answerInviteRenewal(
  tx: Tx,
  input: { userId: string; yes: boolean; newId: string; newTokenHash: string; ttlSeconds: number },
): Promise<{ inviteeName: string; renewed: boolean; full: boolean } | null> {
  const r = await tx.execute(
    sql`select * from app_private.answer_invite_renewal(${input.userId}::uuid, ${input.yes}, ${input.newId}::uuid, ${input.newTokenHash}, make_interval(secs => ${input.ttlSeconds}))`,
  );
  const row = r.rows[0];
  if (!row) return null;
  return {
    inviteeName: row["invitee_name"] as string,
    renewed: row["renewed"] === true,
    full: row["full_family"] === true,
  };
}

/** Current user (admin or co-admin): add or edit a child profile (no phone, parent-managed). */
export async function saveChildProfile(
  tx: Tx,
  input: {
    id: string;
    name: string;
    age: number | null;
    schoolLevel: string | null;
    colour: MemberColour | null;
  },
): Promise<void> {
  await family(
    tx.execute(
      sql`select app_private.save_child_profile(${input.id}::uuid, ${input.name}, ${input.age}::smallint, ${input.schoolLevel}, ${input.colour}::app.member_colour)`,
    ),
  );
}

export interface FamilyMemberRow {
  id: string;
  userId: string | null;
  name: string;
  role: MemberRole;
  colour: MemberColour | null;
  age: number | null;
  schoolLevel: string | null;
  /** Finished sign-up (always false for a child profile). */
  setUp: boolean;
}

/** Current user: their family's members, as members may see them (`app_private.my_family`). */
export async function myFamily(tx: Tx): Promise<FamilyMemberRow[]> {
  const r = await tx.execute(sql`select * from app_private.my_family()`);
  return r.rows.map((row) => ({
    id: row["id"] as string,
    userId: (row["user_id"] as string | null) ?? null,
    name: row["name"] as string,
    role: row["role"] as MemberRole,
    colour: (row["colour"] as MemberColour | null) ?? null,
    age: (row["age"] as number | null) ?? null,
    schoolLevel: (row["school_level"] as string | null) ?? null,
    setUp: row["set_up"] === true,
  }));
}

/** What removing each member would do to AI plans (the remove confirm screen; parents only). */
export interface RemovalPlanEffect {
  memberId: string;
  /** People who would lose their AI plan (no plan of their own, no other plan shared). */
  relying: number;
  /** Whether the current user is one of them. */
  meRelying: boolean;
}

/** Current user: plan effects of removing each member; empty for someone who isn't a parent. */
export async function removalPlanEffects(tx: Tx): Promise<RemovalPlanEffect[]> {
  const r = await tx.execute(sql`select * from app_private.removal_plan_effects()`);
  return r.rows.map((row) => ({
    memberId: row["member_id"] as string,
    relying: Number(row["relying"] ?? 0),
    meRelying: row["me_relying"] === true,
  }));
}

/**
 * Current user (owner or co-admin, ADR-0035): move someone with an account between co-admin,
 * adult and child. Never the owner; a child becomes an adult first (`adult_first`). Leaving
 * the parents ends their plan sharing and linked WhatsApp; the person is told in their chat.
 */
export async function setMemberRole(tx: Tx, memberId: string, role: SettableRole): Promise<void> {
  await family(
    tx.execute(
      sql`select app_private.set_member_role(${memberId}::uuid, ${role}::app.member_role)`,
    ),
  );
}

/** Current user (the owner): make a co-admin the owner; the caller stays on as a co-admin. */
export async function handOverFamily(tx: Tx, memberId: string): Promise<void> {
  await family(tx.execute(sql`select app_private.hand_over_family(${memberId}::uuid)`));
}

/**
 * Current user (owner or co-admin, ADR-0035): remove a member (never yourself or the owner), through the
 * same path as leaving. `boxId`: the household box whose sign-in removal was queued, if any.
 */
export async function removeHouseholdMember(
  tx: Tx,
  id: string,
): Promise<{ ok: boolean; boxId: string | null }> {
  const r = await family(
    tx.execute(sql`select * from app_private.remove_household_member(${id}::uuid)`),
  );
  const row = r.rows[0];
  return { ok: row?.["ok"] === true, boxId: (row?.["box_id"] as string | null) ?? null };
}

export type LeaveOutcome =
  "left" | "closed" | "needs_new_admin" | "remove_members_first" | "not_member";

/**
 * Current user: leave the family (ADR-0021 as built). The owner names the co-admin to hand the
 * family to (ADR-0035) (`newAdminMemberId`), or, alone, closes the family. `boxId`: the household box
 * whose sign-in removal was queued, if any.
 */
export async function leaveMyFamily(
  tx: Tx,
  newAdminMemberId: string | null,
): Promise<{ outcome: LeaveOutcome; boxId: string | null }> {
  const r = await tx.execute(
    sql`select * from app_private.leave_my_family(${newAdminMemberId}::uuid)`,
  );
  const row = r.rows[0];
  return {
    outcome: (row?.["outcome"] as LeaveOutcome | undefined) ?? "not_member",
    boxId: (row?.["box_id"] as string | null | undefined) ?? null,
  };
}

export interface LeavePreview {
  role: MemberRole;
  familyName: string | null;
  /** `yes`; `hand_over` (admin: make the co-admin the admin first); `remove_members_first`. */
  canLeave: "yes" | "hand_over" | "remove_members_first";
  /** The admin is the only member with an account: leaving closes the family. */
  closes: boolean;
  /** Other members with an account. */
  others: number;
  childProfiles: number;
  /** The first co-admin (oldest); `coAdmins` lists every one the owner may hand over to. */
  coAdminMemberId: string | null;
  coAdminName: string | null;
  coAdmins: Array<{ id: string; name: string }>;
  /** Their AI plan is shared with the family. */
  sharesPlan: boolean;
  /** Members who would be left with no AI plan. */
  relying: number;
  /** Items from their calendars on the family's week (they leave it). */
  myCalendarItems: number;
  /** Items on other members' calendars given to them (they go back to that calendar's owner). */
  itemsIOwn: number;
  /** School items read from their mailbox (they leave the School page). */
  mySchoolItems: number;
}

/** Current user: what leaving would do, for the confirm screen. Null when in no family. */
export async function leaveFamilyPreview(tx: Tx): Promise<LeavePreview | null> {
  const r = await tx.execute(sql`select * from app_private.leave_family_preview()`);
  const row = r.rows[0];
  if (!row) return null;
  return {
    role: row["role"] as MemberRole,
    familyName: (row["family_name"] as string | null) ?? null,
    canLeave: row["can_leave"] as LeavePreview["canLeave"],
    closes: row["closes"] === true,
    others: Number(row["others"] ?? 0),
    childProfiles: Number(row["child_profiles"] ?? 0),
    coAdminMemberId: (row["co_admin_member_id"] as string | null) ?? null,
    coAdminName: (row["co_admin_name"] as string | null) ?? null,
    coAdmins: (row["co_admins"] as Array<{ id: string; name: string }> | null) ?? [],
    sharesPlan: row["shares_plan"] === true,
    relying: Number(row["relying"] ?? 0),
    myCalendarItems: Number(row["my_calendar_items"] ?? 0),
    itemsIOwn: Number(row["items_i_own"] ?? 0),
    mySchoolItems: Number(row["my_school_items"] ?? 0),
  };
}
