"use server";

import { z } from "zod";
import type { Provider } from "@/lib/box";
import { finishPlanReconnect, readPlanLink, someoneElse } from "@/lib/chat-connect";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { pollPlan, sendPlanCode, type StartResult, startPlanSignIn } from "@/lib/plan";

/**
 * Reconnecting an AI plan from a link Rift sent in chat. Server Actions are public endpoints: each
 * one checks the signed link again (bound with `.bind(null, token)` by the page) and its input,
 * and refuses someone signed in to the portal as another person (OT-011).
 */
const ProviderSchema = z.enum(["claude", "codex"]);
const NAMES: Record<Provider, string> = { claude: "Claude", codex: "ChatGPT" };

async function claimsOf(token: unknown) {
  const claims = typeof token === "string" ? readPlanLink(token) : null;
  return claims && !someoneElse(claims, await currentUserId()) ? claims : null;
}

export async function reconnectStart(token: unknown, provider: unknown): Promise<StartResult> {
  const claims = await claimsOf(token);
  if (!claims) return { kind: "unavailable" };
  const p = ProviderSchema.parse(provider);
  const r = await startPlanSignIn(claims.userId, p);
  if (r.kind === "connected") await finishPlanReconnect(db(), claims, NAMES[p]);
  return r;
}

export async function reconnectCode(token: unknown, code: unknown): Promise<{ ok: boolean }> {
  const claims = await claimsOf(token);
  if (!claims) return { ok: false };
  const parsed = z.string().trim().min(4).max(400).safeParse(code);
  return { ok: parsed.success && (await sendPlanCode(claims.userId, parsed.data)) };
}

export async function reconnectStatus(
  token: unknown,
  provider: unknown,
): Promise<{ kind: string; planType?: string }> {
  const claims = await claimsOf(token);
  if (!claims) return { kind: "unavailable" };
  const p = ProviderSchema.parse(provider);
  const r = await pollPlan(claims.userId, p);
  if (r.kind === "connected") await finishPlanReconnect(db(), claims, NAMES[p]);
  return "planType" in r && r.planType ? { kind: r.kind, planType: r.planType } : { kind: r.kind };
}
