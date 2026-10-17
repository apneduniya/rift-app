"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import {
  listConnections,
  removeConnection,
  setConnectionSharing,
  setPlanSharing,
} from "@/lib/connections";
import { connector } from "@/lib/connector";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";

/**
 * Connections (flow E7, ADR-0019 as built). Public endpoints: each re-checks the session and
 * validates its input; only the person's own accounts and plans can change (RLS, and the plan
 * sharing trigger for parents only).
 */
async function signedIn(): Promise<string> {
  const userId = await currentUserId();
  if (!userId) redirect("/signin");
  return userId;
}

const Account = z.string().trim().min(1).max(320);

export async function shareConnection(account: unknown, sharing: unknown): Promise<boolean> {
  const userId = await signedIn();
  const a = Account.safeParse(account);
  const s = z.enum(["family_items", "busy_free"]).safeParse(sharing);
  if (!a.success || !s.success) return false;
  return setConnectionSharing(db(), userId, a.data, s.data);
}

/** "Remove and delete" on the confirm screen. */
export async function removeAccount(formData: FormData): Promise<void> {
  const userId = await signedIn();
  const a = Account.safeParse(formData.get("account"));
  if (!a.success) redirect("/connections");
  const mine = (await listConnections(db(), connector(), userId)).some(
    (c) => c.account.toLowerCase() === a.data.toLowerCase(),
  );
  if (!mine) redirect("/connections");
  const r = await removeConnection(db(), connector(), userId, a.data);
  redirect(
    r.failed > 0
      ? "/connections?error=remove"
      : `/connections?removed=${encodeURIComponent(a.data)}`,
  );
}

export async function sharePlan(planId: unknown, share: unknown): Promise<boolean> {
  const userId = await signedIn();
  const id = z.uuid().safeParse(planId);
  const on = z.boolean().safeParse(share);
  if (!id.success || !on.success) return false;
  try {
    const done = await setPlanSharing(db(), userId, id.data, on.data);
    refresh();
    return done;
  } catch {
    return false;
  }
}
