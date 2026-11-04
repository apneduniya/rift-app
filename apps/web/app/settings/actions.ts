"use server";

import { isHhMm, MEMBER_COLOURS, type MemberColour } from "@rift/db";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { setPreferredPlan } from "@/lib/connections";
import { clearSessionCookie, currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { getProgress, mayConnectOwnPlan } from "@/lib/onboarding";
import { pollPlan, sendPlanCode, type StartResult, startPlanSignIn } from "@/lib/plan";
import { currentStep } from "@/lib/steps";
import { leaveFamily } from "@/lib/family";
import { removeSignInsAfter } from "@/lib/leave";
import { saveSettings } from "@/lib/settings";

/**
 * Settings. A public endpoint: re-checks the session, validates every field with zod, and saves
 * only the person's own row (RLS and column grants); the style allowed for their role and a
 * colour nobody else in the family has are checked in `saveSettings` and the database.
 */
export interface SettingsState {
  ok: boolean;
  error: string | null;
}

const Time = z.string().refine(isHhMm);
const OptionalTime = z.union([Time, z.literal("")]).transform((v) => (v === "" ? null : v));

const Settings = z.object({
  style: z.enum(["direct", "warm", "playful", "study_buddy"]),
  colour: z.enum(MEMBER_COLOURS as [MemberColour, ...MemberColour[]]),
  dailySummary: z.boolean(),
  summaryAt: Time,
  summaryLevel: z.enum(["full", "less"]),
  quietStart: OptionalTime,
  quietEnd: OptionalTime,
  emailBackup: z.boolean(),
});

const ERRORS = {
  invalid: "Pick a style and a colour from the ones shown.",
  colour_taken: "Someone in your family has that colour. Pick another.",
  summary_in_quiet_hours: "Your summary time is inside your quiet hours. Change one of them.",
  quiet_hours: "Quiet hours need a start and an end that are different.",
} as const;

export async function updateSettings(
  _prev: SettingsState,
  formData: FormData,
): Promise<SettingsState> {
  const userId = await currentUserId();
  if (!userId) redirect("/signin");
  const input = Settings.safeParse({
    style: formData.get("style"),
    colour: formData.get("colour"),
    dailySummary: formData.get("dailySummary") === "on",
    summaryAt: formData.get("summaryAt"),
    summaryLevel: formData.get("summaryLevel"),
    quietStart: formData.get("quietStart") ?? "",
    quietEnd: formData.get("quietEnd") ?? "",
    emailBackup: formData.get("emailBackup") === "on",
  });
  if (!input.success)
    return {
      ok: false,
      error: formData.get("colour")
        ? "Check the times and try again."
        : "Pick your colour first, then your other choices save.",
    };
  const r = await saveSettings(db(), userId, input.data);
  if (!r.ok) return { ok: false, error: ERRORS[r.error] };
  refresh();
  return { ok: true, error: null };
}

export interface LeaveState {
  error: string | null;
}

/** The co-admin to make the owner (the owner's confirm screen sends it; nobody else does). */
const Leave = z.object({
  newAdmin: z.union([z.uuid(), z.literal("")]).transform((v) => (v === "" ? null : v)),
});

const LEAVE_ERRORS = {
  needs_new_admin: "Your family changed while this page was open. Check who becomes the owner.",
  remove_members_first:
    "Someone still needs to run the family. Make someone a co-admin (or invite one), or remove the other members first.",
} as const;

/**
 * Leave the family (ADR-0021 as built). A public endpoint: re-checks the session and leaves every
 * rule (who may leave, the owner's handover, closing the family) to the database. Afterwards the
 * person is signed out; their next sign-in starts a family of their own.
 */
export async function leave(_prev: LeaveState, formData: FormData): Promise<LeaveState> {
  const userId = await currentUserId();
  if (!userId) redirect("/signin");
  const input = Leave.safeParse({ newAdmin: formData.get("newAdmin") ?? "" });
  if (!input.success) return { error: "That didn't work. Refresh and try again." };
  const r = await leaveFamily(db(), userId, input.data.newAdmin);
  if (r.outcome === "not_member") redirect("/");
  if (r.outcome === "left" || r.outcome === "closed") {
    removeSignInsAfter(r.boxId);
    await clearSessionCookie();
    redirect("/left");
  }
  return { error: LEAVE_ERRORS[r.outcome] };
}

/**
 * Connecting a plan of one's own after sign-up (ADR-0005, choosing between two plans): the same
 * real sign-in as the onboarding step, in the person's own box, for any member who has finished
 * signing up, children included. A new plan is never shared; only a parent can share theirs, on
 * Connections (and the database refuses a child's).
 */
async function signedUpMember(): Promise<string | null> {
  const userId = await currentUserId();
  if (!userId) redirect("/signin");
  const p = await getProgress(db(), userId);
  if (!p || currentStep(p) !== "done" || !mayConnectOwnPlan(p.role)) return null;
  return userId;
}

const PlanProvider = z.enum(["claude", "codex"]);

export async function settingsPlanStart(provider: unknown): Promise<StartResult> {
  const userId = await signedUpMember();
  if (!userId) return { kind: "unavailable" };
  return startPlanSignIn(userId, PlanProvider.parse(provider));
}

export async function settingsPlanCode(code: unknown): Promise<{ ok: boolean }> {
  const userId = await signedUpMember();
  const parsed = z.string().trim().min(4).max(400).safeParse(code);
  if (!userId || !parsed.success) return { ok: false };
  return { ok: await sendPlanCode(userId, parsed.data) };
}

export async function settingsPlanStatus(
  provider: unknown,
): Promise<{ kind: string; planType?: string }> {
  const userId = await signedUpMember();
  if (!userId) return { kind: "unavailable" };
  const r = await pollPlan(userId, PlanProvider.parse(provider));
  return "planType" in r && r.planType ? { kind: r.kind, planType: r.planType } : { kind: r.kind };
}

/** "Otie uses first": which of their own two plans their turns try first. */
export async function choosePreferredPlan(formData: FormData): Promise<void> {
  const userId = await currentUserId();
  if (!userId) redirect("/signin");
  const provider = PlanProvider.safeParse(formData.get("provider"));
  if (provider.success) await setPreferredPlan(db(), userId, provider.data);
  refresh();
}
