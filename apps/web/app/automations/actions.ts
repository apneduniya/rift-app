"use server";

import { DAILY_SUMMARY, isHhMm } from "@rift/db";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import {
  addAutomation,
  DAYS,
  editAutomation,
  removeAutomation,
  setAutomationOn,
} from "@/lib/automations";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";

/**
 * Automations. Public endpoints: each re-checks the session and validates its input; only the
 * person's own routines change (RLS), and the daily summary changes through their settings.
 */
async function signedIn(): Promise<string> {
  const userId = await currentUserId();
  if (!userId) redirect("/signin");
  return userId;
}

const Id = z.union([z.uuid(), z.literal(DAILY_SUMMARY)]);
const At = z.string().refine(isHhMm);

export async function toggleAutomation(id: unknown, on: unknown): Promise<boolean> {
  const userId = await signedIn();
  const i = Id.safeParse(id);
  const o = z.boolean().safeParse(on);
  if (!i.success || !o.success) return false;
  const done = await setAutomationOn(db(), userId, i.data, o.data, new Date());
  refresh();
  return done;
}

export interface EditState {
  ok: boolean;
  error: string | null;
}

export async function editSchedule(_prev: EditState, formData: FormData): Promise<EditState> {
  const userId = await signedIn();
  const i = Id.safeParse(formData.get("id"));
  const at = At.safeParse(formData.get("at"));
  const day = z
    .enum(DAYS)
    .nullable()
    .safeParse(formData.get("day") || null);
  if (!i.success || !at.success || !day.success)
    return { ok: false, error: "Pick a time, like 6:00 pm." };
  const done = await editAutomation(
    db(),
    userId,
    i.data,
    { at: at.data, day: day.data },
    new Date(),
  );
  refresh();
  if (done === "quiet_hours")
    return { ok: false, error: "That's inside your quiet hours. Pick another time." };
  return done ? { ok: true, error: null } : { ok: false, error: "That didn't save. Try again." };
}

export async function deleteAutomation(id: unknown): Promise<boolean> {
  const userId = await signedIn();
  const i = Id.safeParse(id);
  if (!i.success) return false;
  const done = await removeAutomation(db(), userId, i.data);
  refresh();
  return done;
}

/** "Remove" in the edit drawer's confirm dialog: then back to the list, drawer closed. */
export async function removeAutomationForm(formData: FormData): Promise<void> {
  await deleteAutomation(formData.get("id"));
  redirect("/automations");
}

export async function addSuggestion(formData: FormData): Promise<void> {
  const userId = await signedIn();
  const slug = z
    .string()
    .regex(/^[a-z][a-z0-9-]{1,40}$/)
    .safeParse(formData.get("slug"));
  if (slug.success) await addAutomation(db(), userId, slug.data, new Date());
  refresh();
}
