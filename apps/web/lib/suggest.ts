import "server-only";
import { ProfileDetailsSchema } from "@rift/core";
import { latestProfileScan, myFamily, profileCandidateViews, type Tx } from "@rift/db";

/**
 * Why Otie suggests an automation to this person (ADR-0023, as built 2026-10-31): only for what
 * their family and mail give a reason for, never the same fixed list for everyone. Shared by the
 * profile step and the Automations page.
 */
export interface Found {
  /** A child in the family, or a child, school or school platform the scan found. */
  school: boolean;
  /** Mail that looks like bills (counted at the scan's read). */
  bills: boolean;
  /** Mail or events that look like travel, or an upcoming trip the scan found. */
  travel: boolean;
}

const SCHOOL_KINDS: readonly string[] = ["child", "school", "platform"];
const TRIP_WORDS = /\b(trip|holiday|vacation|flight|travel)\b/i;

/** The reason each suggestion is shown, in the person's words; null when there is none. */
const REASONS: Record<string, (f: Found) => string | null> = {
  "school-mail-calendar": (f) => (f.school ? "You have school-age family." : null),
  "homework-check": (f) => (f.school ? "You have school-age family." : null),
  "bills-due": (f) => (f.bills ? "I saw bills in your mail." : null),
  "trip-page": (f) => (f.travel ? "I saw travel plans in your mail or calendar." : null),
};

/** Suggestions with no rule (the daily summary) are always offered. */
export function suggestionReason(slug: string, found: Found): string | null | undefined {
  const rule = REASONS[slug];
  return rule ? rule(found) : undefined;
}

/** From the scan's items (not removed) and counts, and whether the family has a child. */
export function foundFrom(input: {
  items: ReadonlyArray<{ kind: string; name: string }>;
  billMails: number;
  travelItems: number;
  childInFamily: boolean;
}): Found {
  return {
    school: input.childInFamily || input.items.some((i) => SCHOOL_KINDS.includes(i.kind)),
    bills: input.billMails > 0,
    travel:
      input.travelItems > 0 ||
      input.items.some((i) => i.kind === "upcoming_date" && TRIP_WORDS.test(i.name)),
  };
}

/** Whether the current user's family has a child (with a phone, or a profile). */
export async function childInFamily(tx: Tx): Promise<boolean> {
  return (await myFamily(tx)).some((m) => m.role === "child" || m.role === "child_profile");
}

/** The current user's reasons, from their latest scan and their family. */
export async function foundFor(tx: Tx): Promise<Found> {
  const scan = await latestProfileScan(tx);
  const views = scan ? await profileCandidateViews(tx, scan.id) : [];
  const items = views.flatMap((v) => {
    if (v.status === "removed") return [];
    const d = ProfileDetailsSchema.safeParse(v.details);
    return d.success ? [{ kind: d.data.kind, name: d.data.name }] : [];
  });
  return foundFrom({
    items,
    billMails: scan?.billMails ?? 0,
    travelItems: scan?.travelItems ?? 0,
    childInFamily: await childInFamily(tx),
  });
}
