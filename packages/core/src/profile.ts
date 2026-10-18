import { z } from "zod";

/**
 * The profile scan's candidate facts (ADR-0023, MVP scope Flow A step 5 "Here is what I learned").
 * The model proposes them from the person's own mail and calendars; code validates every field,
 * renders every sentence and counts every source. Nothing here is free text from the model beyond
 * short, capped field values.
 */
export const PROFILE_KINDS = [
  "child",
  "partner",
  "helper",
  "school",
  "platform",
  "work",
  "regular_event",
  "key_contact",
  "upcoming_date",
] as const;
export type ProfileKind = (typeof PROFILE_KINDS)[number];
export const ProfileKindSchema = z.enum(PROFILE_KINDS);

/** Who the family list shows (the rest is "About you"). */
export const FAMILY_KINDS: readonly ProfileKind[] = ["child", "partner", "helper"];

const Name = z.string().trim().min(1).max(80);
const Short = z.string().trim().min(1).max(80);
const ForWhom = z.string().trim().min(1).max(60);

/** The fields of each kind; `name` is what the list shows first. */
export const ProfileDetailsSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("child"),
    name: Name,
    age: z.number().int().min(0).max(25).optional(),
    school_level: z.string().trim().min(1).max(40).optional(),
    school: Short.optional(),
    platforms: z.array(z.string().trim().min(1).max(40)).max(6).optional(),
  }),
  z.strictObject({ kind: z.literal("partner"), name: Name }),
  z.strictObject({ kind: z.literal("helper"), name: Name, role: Short.optional() }),
  z.strictObject({ kind: z.literal("school"), name: Name, for: ForWhom.optional() }),
  z.strictObject({ kind: z.literal("platform"), name: Name, for: ForWhom.optional() }),
  z.strictObject({ kind: z.literal("work"), name: Name, role: Short.optional() }),
  z.strictObject({
    kind: z.literal("regular_event"),
    name: Name,
    when: Short,
    for: ForWhom.optional(),
  }),
  z.strictObject({
    kind: z.literal("key_contact"),
    name: Name,
    role: Short,
    for: ForWhom.optional(),
  }),
  z.strictObject({
    kind: z.literal("upcoming_date"),
    name: Name,
    date: z.iso.date(),
    for: ForWhom.optional(),
  }),
]);
export type ProfileDetails = z.infer<typeof ProfileDetailsSchema>;

/** One proposed item as the scan's model reports it: fields, the source refs, a short quote. */
export const ProfileReportItemSchema = z.strictObject({
  details: ProfileDetailsSchema,
  /** Refs from the scan's source list ("m12", "e3"): every mail or event it was seen in. */
  sources: z
    .array(z.string().regex(/^[me]\d{1,4}$/))
    .min(1)
    .max(60),
  /** A few words copied from one of those sources, as evidence (ADR-0008). */
  quote: z.string().trim().min(1).max(160),
});
export type ProfileReportItem = z.infer<typeof ProfileReportItemSchema>;

export const PROFILE_REPORT_MAX_ITEMS = 60;

/** The key two items are the same by: kind plus the lower-cased name. */
export function profileKey(d: Pick<ProfileDetails, "kind" | "name">): string {
  return `${d.kind}:${d.name.toLowerCase().replace(/\s+/g, " ").trim()}`;
}

/** The second line under the name on the profile page. */
export function profileDetailLine(d: ProfileDetails): string {
  switch (d.kind) {
    case "child":
      return [
        d.age !== undefined ? `${d.age}` : null,
        d.school_level ?? null,
        d.school ?? null,
        d.platforms?.length ? d.platforms.join(", ") : null,
      ]
        .filter(Boolean)
        .join(" · ");
    case "partner":
      return "Partner";
    case "helper":
      return d.role ?? "Helper";
    case "school":
    case "platform":
      return d.for ? `For ${d.for}` : d.kind === "school" ? "School" : "School platform";
    case "work":
      return d.role ?? "Work";
    case "regular_event":
      return [d.when, d.for].filter(Boolean).join(" · ");
    case "key_contact":
      return [d.role, d.for].filter(Boolean).join(" · ");
    case "upcoming_date":
      return [d.date, d.for].filter(Boolean).join(" · ");
  }
}

const forWhom = (f: string | undefined) => (f ? ` (${f})` : "");
const counted = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;

/**
 * The memory fact a confirmed item becomes (ADR-0008): one plain sentence rendered by code, in
 * the person's own voice, so it reads like something they said.
 */
export function profileStatement(d: ProfileDetails): string {
  switch (d.kind) {
    case "child": {
      const parts = [
        d.age !== undefined ? `${d.age} years old` : null,
        d.school_level ?? null,
        d.school ? `at ${d.school}` : null,
      ].filter(Boolean);
      const platforms = d.platforms?.length ? ` School platforms: ${d.platforms.join(", ")}.` : "";
      return `${d.name} is my child${parts.length ? `, ${parts.join(", ")}` : ""}.${platforms}`;
    }
    case "partner":
      return `${d.name} is my partner.`;
    case "helper":
      return `${d.name} is our ${d.role ?? "helper"}.`;
    case "school":
      return `${d.name} is a school in our family${forWhom(d.for)}.`;
    case "platform":
      return `${d.name} is a school platform we use${forWhom(d.for)}.`;
    case "work":
      return `I work at ${d.name}${d.role ? ` as ${d.role}` : ""}.`;
    case "regular_event":
      return `${d.name}: ${d.when}${forWhom(d.for)}.`;
    case "key_contact":
      return `${d.name} is our ${d.role}${forWhom(d.for)}.`;
    case "upcoming_date":
      return `${d.name} on ${d.date}${forWhom(d.for)}.`;
  }
}

/** "found in 14 mails", "in 3 calendar events", or both. */
export function sourceCountText(mails: number, events: number): string {
  if (mails > 0 && events > 0)
    return `found in ${counted(mails, "mail", "mails")} and ${counted(events, "event", "events")}`;
  if (events > 0) return `found in ${counted(events, "calendar event", "calendar events")}`;
  return `found in ${counted(mails, "mail", "mails")}`;
}
