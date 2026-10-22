"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { removeLogin, setPaused, setUseBy } from "@/lib/vault";

/**
 * Vault page actions: "Pause all", who may have Otie use a login, and remove. Server Actions are
 * public endpoints: each re-checks the session and validates its input, and the database decides
 * whether this parent may do it (the adder alone changes who may use a login).
 */
async function signedIn(): Promise<string> {
  const userId = await currentUserId();
  if (!userId) redirect("/signin");
  return userId;
}

export async function pauseAll(form: FormData): Promise<void> {
  const userId = await signedIn();
  const paused = z.enum(["1", "0"]).safeParse(form.get("paused"));
  if (!paused.success) return;
  await setPaused(db(), userId, paused.data === "1");
  refresh();
}

export async function changeUseBy(form: FormData): Promise<void> {
  const userId = await signedIn();
  const id = z.uuid().safeParse(form.get("id"));
  const useBy = z.enum(["parents", "me"]).safeParse(form.get("useBy"));
  if (!id.success || !useBy.success) return;
  await setUseBy(db(), userId, id.data, useBy.data);
  refresh();
}

export async function removeVaultLogin(form: FormData): Promise<void> {
  const userId = await signedIn();
  const id = z.uuid().safeParse(form.get("id"));
  if (!id.success) return;
  await removeLogin(db(), userId, id.data);
  // From the item drawer: back to the list, without the removed login's `?item=`.
  redirect("/vault");
}
