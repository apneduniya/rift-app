"use server";

import { redirect } from "next/navigation";
import QRCode from "qrcode";
import { z } from "zod";
import { config } from "@/lib/config";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import {
  finishAppsStep,
  finishPlanStep,
  getProgress,
  issueWhatsAppCode,
  recordConnectedPlan,
  setBrowserTimeZone,
  simPersonName,
  whatsAppLink,
  whatsAppMessage,
} from "@/lib/onboarding";
import { sendPlanCode, type StartResult, startPlanSignIn } from "@/lib/plan";

/**
 * Server Actions are public endpoints: each one re-validates the session through the DAL and its
 * input with zod (ADR-0011), and checks the person is at the step it belongs to.
 */
async function userAt(step: "plan" | "apps" | "whatsapp"): Promise<string> {
  const userId = await currentUserId();
  if (!userId) redirect("/signin");
  const p = await getProgress(db(), userId);
  if (!p || p.status !== "onboarding" || p.step !== step) redirect("/");
  return userId;
}

const Provider = z.enum(["claude", "codex"]);

export async function startPlan(provider: unknown): Promise<StartResult> {
  const userId = await userAt("plan");
  return startPlanSignIn(userId, Provider.parse(provider));
}

export async function submitPlanCode(code: unknown): Promise<{ ok: boolean }> {
  const userId = await userAt("plan");
  const parsed = z.string().trim().min(4).max(400).safeParse(code);
  if (!parsed.success) return { ok: false };
  return { ok: await sendPlanCode(userId, parsed.data) };
}

/** Development only (RIFT_DEV_FAKE_PLAN=1): mark the plan connected without a box. */
export async function devConnectPlan(provider: unknown): Promise<void> {
  if (!config().fakePlan) return;
  const userId = await userAt("plan");
  const p = Provider.parse(provider);
  await recordConnectedPlan(db(), userId, p, p === "claude" ? "max" : "plus");
}

export async function finishPlan(formData: FormData): Promise<void> {
  const userId = await userAt("plan");
  const share = formData.get("share") === "on";
  if (!(await finishPlanStep(db(), userId, share))) redirect("/onboarding/ai");
  redirect("/onboarding/apps");
}

/** "Continue" or "Skip for now" on step 3 (apps are optional). */
export async function finishApps(): Promise<void> {
  const userId = await userAt("apps");
  await finishAppsStep(db(), userId);
  redirect("/onboarding/whatsapp");
}

export interface IssuedCode {
  code: string;
  message: string;
  expiresAt: number;
  link: string;
  qrSvg: string;
}

/** S4: a fresh 8-character code and the links that prefill it. Called by the page, never on render. */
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
  const qrSvg = await QRCode.toString(link, { type: "svg", margin: 1, color: { dark: "#25252d" } });
  return { code, message, expiresAt, link, qrSvg };
}

/** The browser's IANA zone, from setup (see TimeZoneSync); kept unless the person set one. */
export async function syncTimeZone(zone: unknown): Promise<void> {
  const userId = await currentUserId();
  if (!userId || typeof zone !== "string" || !isTimeZone(zone)) return;
  await setBrowserTimeZone(db(), userId, zone);
}

function isTimeZone(zone: string): boolean {
  try {
    return zone.length <= 64 && Boolean(new Intl.DateTimeFormat("en", { timeZone: zone }));
  } catch {
    return false;
  }
}
