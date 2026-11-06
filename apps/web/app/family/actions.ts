"use server";

import { FamilyError, MEMBER_COLOURS, type MemberColour } from "@rift/db";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { config } from "@/lib/config";
import { currentUserId, requestIp } from "@/lib/dal";
import { db } from "@/lib/db";
import {
  acceptInvite,
  askForNewInvite,
  changeRole,
  cleanInviteToken,
  getFamily,
  handOver,
  inviteMember,
  joinUrl,
  removeMember,
  resendInvite,
  revokeInvite,
  saveProfile,
} from "@/lib/family";
import { PROFILE_AGE, sameChild } from "@/lib/family-rules";
import { removeSignInsAfter } from "@/lib/leave";
import { allowAttempt, cleanName, getProgress, pathFor } from "@/lib/onboarding";

/**
 * Family and access (ADR-0021). Server Actions are public endpoints: each re-checks the session,
 * validates its input with zod, and leaves every permission decision (owner or co-admin, the
 * owner's own powers, one family per person, the family cap) to the database functions.
 */
async function signedIn(): Promise<string> {
  const userId = await currentUserId();
  if (!userId) redirect("/signin");
  return userId;
}

export type InviteState =
  | { ok: true; name: string; link: string; message: string }
  | {
      ok: false;
      error: string | null;
      /** A child with this first name is already in the family: the form offers "anyway". */
      duplicate?: string;
    };

const REASONS: Record<string, string> = {
  not_allowed: "Only the family's owner or a co-admin can do that.",
  family_full:
    "Your family is full: 12 people with their own chat, counting open invites. Remove someone or revoke an invite first.",
  adult_first: "Make them an adult first, then a co-admin.",
  bad_member: "That profile isn't in your family any more.",
  bad_name: "Use a name of 1 to 40 characters.",
};

function refusal(error: unknown): InviteState {
  if (error instanceof FamilyError)
    return { ok: false, error: REASONS[error.reason] ?? "That didn't work. Try again." };
  throw error;
}

function linkFor(name: string, token: string): InviteState {
  const link = joinUrl(config().publicUrl, token);
  return {
    ok: true,
    name,
    link,
    message: `Hi ${name}, join our family on Otie. Your own chat with Otie, and our week in one place: ${link}`,
  };
}

const Invite = z.object({
  role: z.enum(["co_admin", "adult", "child"]),
  name: z.string(),
  memberId: z.uuid().optional(),
});

/** Invite a co-admin, an adult or a child with a phone (their own chat). Shows the link once. */
export async function invite(_prev: InviteState, formData: FormData): Promise<InviteState> {
  const userId = await signedIn();
  const input = Invite.safeParse({
    role: formData.get("role"),
    name: formData.get("name"),
    memberId: formData.get("memberId") || undefined,
  });
  const name = input.success ? cleanName(input.data.name) : null;
  if (!input.success || !name) return { ok: false, error: "Tell us their first name." };
  // A new child (not a profile getting a phone) with a name already in the family: warn once.
  if (input.data.role === "child" && !input.data.memberId) {
    const dup = await duplicateOf(userId, name, formData);
    if (dup)
      return {
        ok: false,
        duplicate: name,
        error: `${dup} is already in your family. If ${name} is the same child, open their profile and use "has a phone now", so they keep one School page. If it's a different child, choose Invite anyway.`,
      };
  }
  try {
    const { token } = await inviteMember(db(), userId, {
      role: input.data.role,
      name,
      memberId: input.data.memberId ?? null,
    });
    return linkFor(name, token);
  } catch (error) {
    return refusal(error);
  }
}

const Id = z.uuid();

/**
 * The duplicate-child warning (live run 3; Adarsh, 2026-10-22): the name of a child already in
 * the family (or invited) with this first name, unless the parent already chose "anyway" for
 * this same name (`confirmDuplicate`). A warning only: two children may share a name.
 */
async function duplicateOf(userId: string, name: string, formData: FormData) {
  const confirmed = formData.get("confirmDuplicate");
  if (typeof confirmed === "string" && confirmed.toLowerCase() === name.toLowerCase()) return null;
  const family = await getFamily(db(), userId);
  return family ? sameChild(name, family) : null;
}

/** A new link for an invite (the old one stops working). */
export async function resend(inviteId: unknown, name: unknown): Promise<InviteState> {
  const userId = await signedIn();
  const id = Id.safeParse(inviteId);
  const who = typeof name === "string" ? (cleanName(name) ?? "them") : "them";
  if (!id.success) return { ok: false, error: null };
  try {
    const r = await resendInvite(db(), userId, id.data);
    return r ? linkFor(who, r.token) : { ok: false, error: "That invite can't be resent." };
  } catch (error) {
    return refusal(error);
  }
}

export async function revoke(inviteId: unknown): Promise<boolean> {
  const userId = await signedIn();
  const id = Id.safeParse(inviteId);
  if (!id.success) return false;
  try {
    return await revokeInvite(db(), userId, id.data);
  } catch (error) {
    if (error instanceof FamilyError) return false;
    throw error;
  }
}

export async function remove(memberId: unknown): Promise<boolean> {
  const userId = await signedIn();
  const id = Id.safeParse(memberId);
  if (!id.success) return false;
  try {
    const r = await removeMember(db(), userId, id.data);
    removeSignInsAfter(r.boxId);
    return r.ok;
  } catch (error) {
    if (error instanceof FamilyError) return false;
    throw error;
  }
}

/** Where a form-shaped family action may send the person back to (never a URL from input). */
const Back = z.enum(["/family", "/start/family"]).catch("/family");

/**
 * "Remove" in the confirm dialog (a form post): the same path as `remove`, then back to the page
 * without its drawer. The page shows the family as it is now.
 */
export async function removeMemberForm(formData: FormData): Promise<void> {
  const back = Back.parse(formData.get("back"));
  await remove(formData.get("id"));
  redirect(back);
}

const RoleChange = z.object({
  id: z.uuid(),
  role: z.enum(["co_admin", "adult", "child"]),
});

/**
 * "Make a co-admin" / "Make an adult" / "Make a child" in a member's drawer (ADR-0035): any parent
 * may, never for the owner; the database decides. Back to the member, with why if it refused.
 */
export async function changeRoleForm(formData: FormData): Promise<void> {
  const userId = await signedIn();
  const input = RoleChange.safeParse({ id: formData.get("id"), role: formData.get("role") });
  if (!input.success) redirect("/family");
  let reason: string | null = null;
  try {
    await changeRole(db(), userId, input.data.id, input.data.role);
  } catch (error) {
    if (!(error instanceof FamilyError)) throw error;
    reason = error.reason;
  }
  redirect(`/family?member=${input.data.id}${reason ? `&error=${reason}` : ""}`);
}

/** "Make owner" (the owner only): the co-admin becomes the owner, the caller a co-admin. */
export async function handOverForm(formData: FormData): Promise<void> {
  const userId = await signedIn();
  const id = Id.safeParse(formData.get("id"));
  if (!id.success) redirect("/family");
  let reason: string | null = null;
  try {
    await handOver(db(), userId, id.data);
  } catch (error) {
    if (!(error instanceof FamilyError)) throw error;
    reason = `handover_${error.reason}`;
  }
  redirect(`/family?member=${id.data}${reason ? `&error=${reason}` : ""}`);
}

/** "Revoke" in the confirm dialog: the link stops working now. */
export async function revokeForm(formData: FormData): Promise<void> {
  await revoke(formData.get("id"));
  refresh();
}

const Profile = z.object({
  id: z.uuid().optional(),
  name: z.string(),
  // A profile is for a young child without a phone: 0 to 12, as the prototype asks (2026-10-22,
  // for Adarsh to confirm). Older children get their own chat through an invite. The database
  // still allows 0 to 30, so profiles saved before keep their age until they are next edited.
  age: z.coerce.number().int().min(PROFILE_AGE.min).max(PROFILE_AGE.max).optional(),
  schoolLevel: z.string().trim().max(40).optional(),
  colour: z.enum(MEMBER_COLOURS as [string, ...string[]]).optional(),
});

export interface ProfileState {
  ok: boolean;
  error: string | null;
  /** A child with this first name is already in the family: the form offers "anyway". */
  duplicate?: string;
}

/** Add or edit a young child's profile (no phone, no sign-in; the parents manage it). */
export async function saveChildProfile(
  _prev: ProfileState,
  formData: FormData,
): Promise<ProfileState> {
  const userId = await signedIn();
  const input = Profile.safeParse({
    id: formData.get("id") || undefined,
    name: formData.get("name"),
    age: formData.get("age") || undefined,
    schoolLevel: formData.get("schoolLevel") || undefined,
    colour: formData.get("colour") || undefined,
  });
  if (!input.success && input.error.issues.some((i) => i.path[0] === "age"))
    return { ok: false, error: PROFILE_AGE.error };
  const name = input.success ? cleanName(input.data.name) : null;
  if (!input.success || !name) return { ok: false, error: "Tell us their first name." };
  if (!input.data.id) {
    const dup = await duplicateOf(userId, name, formData);
    if (dup)
      return {
        ok: false,
        duplicate: name,
        error: `${dup} is already in your family. If it's a different child, choose Add anyway.`,
      };
  }
  try {
    await saveProfile(db(), userId, {
      id: input.data.id ?? null,
      name,
      age: input.data.age ?? null,
      schoolLevel: input.data.schoolLevel || null,
      colour: (input.data.colour as MemberColour | undefined) ?? null,
    });
    return { ok: true, error: null };
  } catch (error) {
    if (error instanceof FamilyError)
      return { ok: false, error: REASONS[error.reason] ?? "That didn't work. Try again." };
    if ((error as { cause?: { code?: string } }).cause?.code === "23505")
      return { ok: false, error: "Someone in your family has that colour. Pick another." };
    throw error;
  }
}

/**
 * The join page's "Accept invitation" for someone already signed in: redeemed now, bound to this
 * session's person. (Signed out, the page links to /join/:token/accept, which signs in first.)
 */
export async function accept(token: unknown): Promise<void> {
  const t = typeof token === "string" ? cleanInviteToken(token) : null;
  if (!t) redirect("/");
  const userId = await currentUserId();
  if (!userId) redirect(`/join/${t}`);
  const outcome = await acceptInvite(db(), userId, t);
  if (outcome !== "joined" && outcome !== "already_member") redirect(`/join/${t}?error=${outcome}`);
  const p = await getProgress(db(), userId);
  redirect(p ? pathFor(p) : "/");
}

/** Flow E6: "Ask for a new invitation" on an expired link. Rate limited per IP. */
export async function askAgain(token: unknown): Promise<"asked" | "cannot"> {
  const t = typeof token === "string" ? cleanInviteToken(token) : null;
  if (!t) return "cannot";
  const c = config();
  if (!(await allowAttempt(db(), c.codeHashKey, "inviteIp", await requestIp()))) return "cannot";
  return (await askForNewInvite(db(), t)) ? "asked" : "cannot";
}
