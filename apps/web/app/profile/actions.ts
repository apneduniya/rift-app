"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import {
  editCandidate,
  parseSwitches,
  queueScan,
  reviewCandidate,
  saveProfile,
} from "@/lib/profile";

/**
 * "What I learned" (ADR-0023): Server Actions are public endpoints, so each re-checks the
 * session and validates its input; the database's owner-only RLS decides whose items they touch.
 * The sign-up step's Save (which also moves sign-up on) is in `app/start/actions.ts`.
 */
async function me(): Promise<string> {
  const userId = await currentUserId();
  if (!userId) redirect("/signin");
  return userId;
}

const Id = z.uuid();

export async function reviewItem(id: unknown, action: unknown): Promise<boolean> {
  const userId = await me();
  const i = Id.safeParse(id);
  const a = z.enum(["confirm", "remove", "undo"]).safeParse(action);
  if (!i.success || !a.success) return false;
  const ok = await reviewCandidate(db(), userId, i.data, a.data);
  refresh();
  return ok;
}

export async function editItem(id: unknown, details: unknown): Promise<boolean> {
  const userId = await me();
  const i = Id.safeParse(id);
  if (!i.success) return false;
  const ok = await editCandidate(db(), userId, i.data, details);
  refresh();
  return ok;
}

export async function scanAgain(): Promise<void> {
  const userId = await me();
  await queueScan(db(), userId, true);
  refresh();
}

/** Save from the page reached after sign-up (Home's "your profile is ready"). */
export async function saveLater(switches: unknown): Promise<void> {
  const userId = await me();
  await saveProfile(db(), userId, parseSwitches(switches));
  redirect("/home");
}
