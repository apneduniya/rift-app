"use server";

import { FamilyError } from "@rift/db";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { changeOwner, refreshFamilyWeek } from "@/lib/week";

/**
 * Family Week's Server Actions. Public endpoints: each re-checks the session and validates its
 * input; who may change what is decided by the database functions (ADR-0022).
 */
async function signedIn(): Promise<string> {
  const userId = await currentUserId();
  if (!userId) redirect("/signin?next=week");
  return userId;
}

/** "Refresh": the worker reads everyone's calendars within a minute. */
export async function refreshWeek(): Promise<void> {
  const userId = await signedIn();
  await refreshFamilyWeek(db(), userId);
  refresh();
}

const Owner = z.object({ item: z.uuid(), member: z.uuid() });

/** Give an item to someone else in the family (admin, co-admin or its owner). */
export async function giveItem(formData: FormData): Promise<void> {
  const userId = await signedIn();
  const input = Owner.safeParse({ item: formData.get("item"), member: formData.get("member") });
  if (!input.success) redirect("/p/week?error=owner");
  try {
    await changeOwner(db(), userId, input.data.item, input.data.member);
  } catch (error) {
    if (error instanceof FamilyError) redirect("/p/week?error=owner");
    throw error;
  }
  refresh();
}
