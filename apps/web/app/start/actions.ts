"use server";

import { after } from "next/server";
import { MEMBER_COLOURS } from "@rift/db";
import { redirect } from "next/navigation";
import QRCode from "qrcode";
import { z } from "zod";
import { config } from "@/lib/config";
import { setConnectionSharing } from "@/lib/connections";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import {
  finishAccountsStep,
  finishFamilyStep,
  finishPlanStep,
  finishSimpleStep,
  getProgress,
  issueWhatsAppCode,
  recordConnectedPlan,
  savePersonality,
  setBrowserTimeZone,
  setDailySummary,
  simPersonName,
  whatsAppLink,
  whatsAppMessage,
} from "@/lib/onboarding";
import { sendPlanCode, type StartResult, startPlanSignIn, warmPlanBox } from "@/lib/plan";
import { parseSwitches, saveProfile } from "@/lib/profile";
import { currentStep, pathFor, type Step } from "@/lib/steps";

/**
 * Server Actions are public endpoints: each one re-validates the session through the DAL and its
 * input with zod (ADR-0011), and checks the person is at the step it belongs to — for their role,
 * so a child can't post to a parent's step.
 */
async function userAt(step: Step): Promise<string> {
  const userId = await currentUserId();
  if (!userId) redirect("/signin");
  const p = await getProgress(db(), userId);
  if (!p || currentStep(p) !== step) redirect(p ? pathFor(p) : "/");
  return userId;
}

async function next(userId: string): Promise<never> {
  const p = await getProgress(db(), userId);
  redirect(p ? pathFor(p) : "/");
}

const Provider = z.enum(["claude", "codex"]);

export async function startPlan(provider: unknown): Promise<StartResult> {
  const userId = await userAt("ai");
  return startPlanSignIn(userId, Provider.parse(provider));
}

/**
 * Starts the person's box in the background when the AI step opens (OT-110). The start runs in
 * `after`, once this action has answered: the App Router runs a page's Server Actions one at a time,
 * so an awaited box start would hold up a Continue tap behind it (review bot on #111).
 */
export async function warmPlan(): Promise<void> {
  const userId = await userAt("ai");
  after(() => warmPlanBox(userId));
}

export async function submitPlanCode(code: unknown): Promise<{ ok: boolean }> {
  const userId = await userAt("ai");
  const parsed = z.string().trim().min(4).max(400).safeParse(code);
  if (!parsed.success) return { ok: false };
  return { ok: await sendPlanCode(userId, parsed.data) };
}

/** Development only (RIFT_DEV_FAKE_PLAN=1): mark the plan connected without a box. */
export async function devConnectPlan(provider: unknown): Promise<void> {
  if (!config().fakePlan) return;
  const userId = await userAt("ai");
  const p = Provider.parse(provider);
  await recordConnectedPlan(db(), userId, p, p === "claude" ? "max" : "plus");
}

export async function finishPlan(formData: FormData): Promise<void> {
  const userId = await userAt("ai");
  const share = formData.get("share") === "on";
  if (!(await finishPlanStep(db(), userId, share))) redirect("/start/ai");
  await next(userId);
}

/** "Continue" on the accounts step: at least one mail or calendar account. */
export async function finishAccounts(): Promise<void> {
  const userId = await userAt("accounts");
  if (!(await finishAccountsStep(db(), userId))) redirect("/start/accounts?error=none");
  await next(userId);
}

/**
 * "Here is what I learned" (ADR-0023): Save what the person confirmed and the automations as
 * switched, then move on. Skip moves on without saving; the scan keeps running and Home says
 * when the profile is ready.
 */
export async function saveProfileStep(switches: unknown): Promise<void> {
  const userId = await userAt("profile");
  await saveProfile(db(), userId, parseSwitches(switches));
  await finishSimpleStep(db(), userId, "profile");
  await next(userId);
}

export async function skipProfile(): Promise<void> {
  const userId = await userAt("profile");
  await finishSimpleStep(db(), userId, "profile");
  await next(userId);
}

export async function finishSharing(formData: FormData): Promise<void> {
  const userId = await userAt("sharing");
  if (formData.get("reviewed") !== "on") redirect("/start/sharing?error=review");
  await finishSimpleStep(db(), userId, "sharing");
  await next(userId);
}

export async function finishSchool(): Promise<void> {
  const userId = await userAt("school");
  await finishSimpleStep(db(), userId, "school");
  await next(userId);
}

const Personality = z.object({
  style: z.enum(["direct", "warm", "playful", "study_buddy"]),
  colour: z.enum(MEMBER_COLOURS as [string, ...string[]]),
});

export interface PersonalityState {
  error: string | null;
}

/** How Otie talks to you, and your colour (each person's own choice). */
export async function choosePersonality(
  _prev: PersonalityState,
  formData: FormData,
): Promise<PersonalityState> {
  const userId = await userAt("personality");
  const input = Personality.safeParse({
    style: formData.get("style"),
    colour: formData.get("colour"),
  });
  if (!input.success) return { error: "Pick a style and a colour." };
  const r = await savePersonality(db(), userId, {
    style: input.data.style,
    colour: input.data.colour as (typeof MEMBER_COLOURS)[number],
  });
  if (!r.ok)
    return {
      error:
        r.error === "colour_taken"
          ? "Someone in your family just took that colour. Pick another."
          : "Pick one of the styles shown.",
    };
  return next(userId);
}

const FamilyName = z.string().trim().max(40);

export async function finishFamily(formData: FormData): Promise<void> {
  const userId = await userAt("family");
  const name = FamilyName.safeParse(formData.get("familyName") ?? "");
  await finishFamilyStep(db(), userId, name.success && name.data ? name.data : null);
  await next(userId);
}

/** What the family sees from one of your accounts (Connections data, ADR-0019 as built). */
export async function shareAccount(account: unknown, sharing: unknown): Promise<boolean> {
  const userId = await currentUserId();
  const a = z.string().trim().min(1).max(320).safeParse(account);
  const s = z.enum(["family_items", "busy_free"]).safeParse(sharing);
  if (!userId || !a.success || !s.success) return false;
  return setConnectionSharing(db(), userId, a.data, s.data);
}

/** The 6pm summary toggle on the last screen (and later in Settings). */
export async function toggleDailySummary(on: unknown): Promise<void> {
  const userId = await currentUserId();
  if (!userId || typeof on !== "boolean") return;
  await setDailySummary(db(), userId, on);
}

export interface IssuedCode {
  code: string;
  message: string;
  expiresAt: number;
  link: string;
  qrSvg: string;
}

/** A fresh link code and the links that prefill it. Called by the page, never on render. */
export async function issueCode(): Promise<IssuedCode> {
  const userId = await userAt("whatsapp");
  const c = config();
  const progress = await getProgress(db(), userId);
  const { code, expiresAt } = await issueWhatsAppCode(db(), userId, c.codeHashKey);
  const message = whatsAppMessage(code);
  const link = whatsAppLink({
    riftNumber: c.whatsappNumber,
    text: message,
    simUrl: c.waSimUrl,
    simName: simPersonName(progress?.displayName ?? null, userId),
  });
  const qrSvg = await QRCode.toString(link, { type: "svg", margin: 1, color: { dark: "#3e2b22" } });
  return { code, message, expiresAt, link, qrSvg };
}

/** The browser's IANA zone (see TimeZoneSync); kept unless the person set one. False: signed out. */
export async function syncTimeZone(zone: unknown): Promise<boolean> {
  const userId = await currentUserId();
  if (!userId || typeof zone !== "string" || !isTimeZone(zone)) return false;
  await setBrowserTimeZone(db(), userId, zone);
  return true;
}

function isTimeZone(zone: string): boolean {
  try {
    return zone.length <= 64 && Boolean(new Intl.DateTimeFormat("en", { timeZone: zone }));
  } catch {
    return false;
  }
}
