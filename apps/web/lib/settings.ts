import "server-only";
import {
  type ChatStyle,
  type Database,
  inQuietHours,
  type MemberColour,
  mySummarySettings,
  schema,
  setSummarySettings,
  type SummarySettings,
  withUser,
} from "@rift/db";
import { and, eq, isNotNull, ne } from "drizzle-orm";
import { pgCode, STYLES_FOR } from "./onboarding";

/**
 * Settings (MVP scope Part 6 C): personality, colour, the daily summary (on/off, time, less),
 * quiet hours and the email backup choice. Each person changes only their own row (RLS and
 * column grants); the worker moves their summary routine to match within a minute.
 */
export interface SettingsView extends SummarySettings {
  role: "admin" | "co_admin" | "adult" | "child" | "child_profile";
  style: ChatStyle | null;
  colour: MemberColour | null;
  styles: readonly ChatStyle[];
  /** Colours someone else in the family has. */
  takenColours: MemberColour[];
  timeZone: string;
}

export async function getSettings(db: Database, userId: string): Promise<SettingsView | null> {
  return withUser(db, userId, async (tx) => {
    const M = schema.householdMembers;
    const [m] = await tx.select().from(M).where(eq(M.userId, userId));
    const summary = await mySummarySettings(tx, userId);
    const [u] = await tx
      .select({ timeZone: schema.users.timeZone })
      .from(schema.users)
      .where(eq(schema.users.id, userId));
    if (!m || !summary) return null;
    const others = await tx
      .select({ colour: M.colour })
      .from(M)
      .where(and(eq(M.householdId, m.householdId), ne(M.id, m.id), isNotNull(M.colour)));
    return {
      ...summary,
      role: m.role,
      style: m.style,
      colour: m.colour,
      styles: STYLES_FOR[m.role === "child" ? "child" : "parent"],
      takenColours: others.flatMap((o) => (o.colour ? [o.colour] : [])),
      timeZone: u?.timeZone ?? "Asia/Singapore",
    };
  });
}

export interface SettingsInput {
  style: ChatStyle;
  colour: MemberColour;
  dailySummary: boolean;
  summaryAt: string;
  summaryLevel: "full" | "less";
  quietStart: string | null;
  quietEnd: string | null;
  emailBackup: boolean;
}

export type SaveResult =
  | { ok: true }
  | { ok: false; error: "invalid" | "colour_taken" | "summary_in_quiet_hours" | "quiet_hours" };

/** Saves every setting at once; refuses a style not offered to them and a taken colour. */
export async function saveSettings(
  db: Database,
  userId: string,
  input: SettingsInput,
): Promise<SaveResult> {
  if (
    (input.quietStart === null) !== (input.quietEnd === null) ||
    (input.quietStart && input.quietStart === input.quietEnd)
  )
    return { ok: false, error: "quiet_hours" };
  if (input.dailySummary && inQuietHours(input.summaryAt, input.quietStart, input.quietEnd))
    return { ok: false, error: "summary_in_quiet_hours" };
  try {
    return await withUser(db, userId, async (tx) => {
      const M = schema.householdMembers;
      const [m] = await tx.select({ role: M.role }).from(M).where(eq(M.userId, userId));
      if (!m) return { ok: false, error: "invalid" } as const;
      if (!STYLES_FOR[m.role === "child" ? "child" : "parent"].includes(input.style))
        return { ok: false, error: "invalid" } as const;
      await tx
        .update(M)
        .set({ style: input.style, colour: input.colour })
        .where(eq(M.userId, userId));
      await setSummarySettings(tx, userId, {
        dailySummary: input.dailySummary,
        summaryAt: input.summaryAt,
        summaryLevel: input.summaryLevel,
        quietStart: input.quietStart,
        quietEnd: input.quietEnd,
        emailBackup: input.emailBackup,
      });
      return { ok: true } as const;
    });
  } catch (error) {
    if (pgCode(error) === "23505") return { ok: false, error: "colour_taken" };
    throw error;
  }
}

/**
 * The person's own name, as the family and Otie see it (`users.display_name`; RLS lets each user
 * change only their own row). People who signed up with an emailed code have none until they set
 * it, and show as "Family admin" or "Family member" meanwhile.
 */
export async function saveDisplayName(db: Database, userId: string, name: string): Promise<void> {
  await withUser(db, userId, (tx) =>
    tx.update(schema.users).set({ displayName: name }).where(eq(schema.users.id, userId)),
  );
}
