"use server";

import { z } from "zod";
import type { Provider } from "@/lib/box";
import { finishPlanReconnect, readPlanLink } from "@/lib/chat-connect";
import { db } from "@/lib/db";
import { pollPlan, sendPlanCode, type StartResult, startPlanSignIn } from "@/lib/plan";

/**
 * Reconnecting an AI plan from a link Rift sent in chat. Server Actions are public endpoints: each
 * one checks the signed link again (bound with `.bind(null, token)` by the page) and its input.
 */
const ProviderSchema = z.enum(["claude", "codex"]);
const NAMES: Record<Provider, string> = { claude: "Claude", codex: "ChatGPT" };

function claimsOf(token: unknown) {
  return typeof token === "string" ? readPlanLink(token) : null;
}

export async function reconnectStart(token: unknown, provider: unknown): Promise<StartResult> {
  const claims = claimsOf(token);
  if (!claims) return { kind: "unavailable" };
  const p = ProviderSchema.parse(provider);
  const r = await startPlanSignIn(claims.userId, p);
  if (r.kind === "connected") await finishPlanReconnect(db(), claims, NAMES[p]);
  return r;
}

export async function reconnectCode(token: unknown, code: unknown): Promise<{ ok: boolean }> {
  const claims = claimsOf(token);
  if (!claims) return { ok: false };
  const parsed = z.string().trim().min(4).max(400).safeParse(code);
  return { ok: parsed.success && (await sendPlanCode(claims.userId, parsed.data)) };
}

export async function reconnectStatus(
  token: unknown,
  provider: unknown,
): Promise<{ kind: string; planType?: string }> {
  const claims = claimsOf(token);
  if (!claims) return { kind: "unavailable" };
  const p = ProviderSchema.parse(provider);
  const r = await pollPlan(claims.userId, p);
  if (r.kind === "connected") await finishPlanReconnect(db(), claims, NAMES[p]);
  return "planType" in r && r.planType ? { kind: r.kind, planType: r.planType } : { kind: r.kind };
}
