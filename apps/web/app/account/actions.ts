"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { saveDisplayName } from "@/lib/settings";

/** Your account. A public endpoint: re-checks the session and saves only the person's own row. */
export interface NameState {
  ok: boolean;
  error: string | null;
}

const Name = z
  .string()
  .transform((s) => s.trim().replace(/\s+/g, " "))
  .pipe(z.string().min(1).max(40));

export async function updateName(_prev: NameState, formData: FormData): Promise<NameState> {
  const userId = await currentUserId();
  if (!userId) redirect("/signin");
  const name = Name.safeParse(formData.get("name") ?? "");
  if (!name.success) return { ok: false, error: "Type a name of 1 to 40 characters." };
  await saveDisplayName(db(), userId, name.data);
  refresh();
  return { ok: true, error: null };
}
