"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { addFeed, removeFeed } from "@/lib/school";

/**
 * School calendar links in Family settings (ADR-0023). Public endpoints: each re-checks the
 * session and validates input; who may add or remove (parents only) is decided by the database.
 * The link is sealed to its row before it is stored and never sent back to the browser.
 */
async function signedIn(): Promise<string> {
  const userId = await currentUserId();
  if (!userId) redirect("/signin");
  return userId;
}

export type SchoolLinkState = { ok: boolean; message: string | null };

const Add = z.object({ child: z.uuid(), url: z.string().min(1).max(2048) });

const MESSAGES = {
  added: "Saved. Otie reads it within a minute, then every day.",
  exists: "That link is already saved for this child.",
  too_many: "That's 5 links for this child already. Remove one first.",
  off: "Calendar links aren't available yet.",
  bad_link: "Use the calendar link that starts with https:// or webcal://.",
  not_allowed: "Only a parent can add calendar links.",
} as const;

export async function addSchoolLink(
  _prev: SchoolLinkState,
  formData: FormData,
): Promise<SchoolLinkState> {
  const userId = await signedIn();
  const input = Add.safeParse({ child: formData.get("child"), url: formData.get("url") });
  if (!input.success) return { ok: false, message: MESSAGES.bad_link };
  const r = await addFeed(db(), userId, input.data.child, input.data.url);
  refresh();
  return r.ok
    ? { ok: r.status !== "too_many", message: MESSAGES[r.status] }
    : { ok: false, message: MESSAGES[r.reason] };
}

export async function removeSchoolLink(formData: FormData): Promise<void> {
  const userId = await signedIn();
  const id = z.uuid().safeParse(formData.get("feed"));
  if (id.success) await removeFeed(db(), userId, id.data);
  refresh();
}
