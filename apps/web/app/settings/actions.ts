"use server";

import { isHhMm, MEMBER_COLOURS, type MemberColour } from "@rift/db";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { saveSettings } from "@/lib/settings";

/**
 * Settings. A public endpoint: re-checks the session, validates every field with zod, and saves
 * only the person's own row (RLS and column grants); the style allowed for their role and a
 * colour nobody else in the family has are checked in `saveSettings` and the database.
 */
export interface SettingsState {
  ok: boolean;
  error: string | null;
}

const Time = z.string().refine(isHhMm);
const OptionalTime = z.union([Time, z.literal("")]).transform((v) => (v === "" ? null : v));

const Settings = z.object({
  style: z.enum(["direct", "warm", "playful", "study_buddy"]),
  colour: z.enum(MEMBER_COLOURS as [MemberColour, ...MemberColour[]]),
  dailySummary: z.boolean(),
  summaryAt: Time,
  summaryLevel: z.enum(["full", "less"]),
  quietStart: OptionalTime,
  quietEnd: OptionalTime,
  emailBackup: z.boolean(),
});

const ERRORS = {
  invalid: "Pick a style and a colour from the ones shown.",
  colour_taken: "Someone in your family has that colour. Pick another.",
  summary_in_quiet_hours: "Your summary time is inside your quiet hours. Change one of them.",
  quiet_hours: "Quiet hours need a start and an end that are different.",
} as const;

export async function updateSettings(
  _prev: SettingsState,
  formData: FormData,
): Promise<SettingsState> {
  const userId = await currentUserId();
  if (!userId) redirect("/signin");
  const input = Settings.safeParse({
    style: formData.get("style"),
    colour: formData.get("colour"),
    dailySummary: formData.get("dailySummary") === "on",
    summaryAt: formData.get("summaryAt"),
    summaryLevel: formData.get("summaryLevel"),
    quietStart: formData.get("quietStart") ?? "",
    quietEnd: formData.get("quietEnd") ?? "",
    emailBackup: formData.get("emailBackup") === "on",
  });
  if (!input.success) return { ok: false, error: "Check the times and try again." };
  const r = await saveSettings(db(), userId, input.data);
  if (!r.ok) return { ok: false, error: ERRORS[r.error] };
  refresh();
  return { ok: true, error: null };
}
