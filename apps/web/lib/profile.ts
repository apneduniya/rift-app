import { createHash } from "node:crypto";
import {
  FAMILY_KINDS,
  PROFILE_KINDS,
  type ProfileDetails,
  ProfileDetailsSchema,
  type ProfileKind,
  profileDetailLine,
  profileStatement,
  sourceCountText,
  uuidv7,
} from "@rift/core";
import {
  candidateEvidence,
  DAILY_SUMMARY,
  type Database,
  FamilyError,
  latestProfileScan,
  mySummarySettings,
  myFamily,
  OPEN_SCAN,
  profileCandidateViews,
  queueProfileScan,
  saveChildProfile,
  schema,
  type Tx,
  updateProfileCandidate,
  withUser,
} from "@rift/db";
import { PROFILE_SUGGESTIONS, template } from "@rift/templates";
import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { addAutomation, setAutomationOn } from "./automations";

/**
 * "Here is what I learned" (MVP scope Flow A step 5, ADR-0023): the profile scan's progress, the
 * candidates it proposed with their source counts, and the suggested automations. Everything is
 * the person's own until they confirm it and save: then children become child profiles (Family
 * step, ADR-0021), confirmed items become memory facts with their evidence (ADR-0008), and the
 * automations they left on become routines on their own plan.
 */

/** A read that hasn't moved for this long is shown as stuck, with "Scan again". */
const STALE_MS = 15 * 60_000;

export interface ScanProgress {
  status: "queued" | "reading" | "extracting" | "ready" | "failed";
  mailsRead: number;
  eventsRead: number;
  accountsRead: number;
  stale: boolean;
  saved: boolean;
}

export interface CandidateItem {
  id: string;
  kind: ProfileKind;
  name: string;
  line: string;
  sources: string;
  quote: string | null;
  status: "proposed" | "confirmed" | "removed";
  saved: boolean;
  details: ProfileDetails;
}

export interface SuggestedAutomation {
  slug: string;
  name: string;
  description: string;
  on: boolean;
}

export interface ProfileView {
  scan: ScanProgress | null;
  family: CandidateItem[];
  about: CandidateItem[];
  automations: SuggestedAutomation[];
  /** The read isn't finished: suggestions that depend on what it finds come after. */
  moreToSuggest: boolean;
}

const order = (kind: string) => (PROFILE_KINDS as readonly string[]).indexOf(kind);

export async function getProfileView(
  db: Database,
  userId: string,
  now = new Date(),
): Promise<ProfileView> {
  return withUser(db, userId, async (tx) => {
    const scan = await latestProfileScan(tx);
    const views = scan ? await profileCandidateViews(tx, scan.id) : [];
    // By kind (children first), then the most often seen first.
    const sorted = views.toSorted(
      (a, b) => order(a.kind) - order(b.kind) || b.mails + b.events - (a.mails + a.events),
    );
    const items: CandidateItem[] = sorted.flatMap((v) => {
      const d = ProfileDetailsSchema.safeParse(v.details);
      if (!d.success) return [];
      return [
        {
          id: v.id,
          kind: d.data.kind,
          name: d.data.name,
          line: profileDetailLine(d.data),
          sources: sourceCountText(v.mails, v.events),
          quote: v.quote,
          status: v.status,
          saved: v.savedAt !== null,
          details: d.data,
        },
      ];
    });
    const open = scan && (OPEN_SCAN as readonly string[]).includes(scan.status);
    const kept = items.filter((i) => i.status !== "removed");
    const found: Found = {
      school: kept.some((i) => SCHOOL_KINDS.includes(i.kind)),
      bills: (scan?.billMails ?? 0) > 0,
      travel:
        (scan?.travelItems ?? 0) > 0 ||
        kept.some((i) => i.kind === "upcoming_date" && TRIP_WORDS.test(i.name)),
    };
    return {
      scan: scan
        ? {
            status: scan.status,
            mailsRead: scan.mailsRead,
            eventsRead: scan.eventsRead,
            accountsRead: scan.accountsRead,
            stale:
              Boolean(open) &&
              scan.status !== "queued" &&
              now.getTime() - scan.updatedAt.getTime() > STALE_MS,
            saved: scan.savedAt !== null,
          }
        : null,
      family: items.filter((i) => FAMILY_KINDS.includes(i.kind)),
      about: items.filter((i) => !FAMILY_KINDS.includes(i.kind)),
      automations: await suggestedAutomations(tx, userId, found),
      moreToSuggest: Boolean(open),
    };
  });
}

/** What the scan found that a suggestion depends on. */
interface Found {
  school: boolean;
  bills: boolean;
  travel: boolean;
}

const SCHOOL_KINDS: readonly string[] = ["child", "school", "platform"];
const TRIP_WORDS = /\b(trip|holiday|vacation|flight|travel)\b/i;

/** Which suggestions this person's mail and calendars give a reason for (the summary always). */
const NEEDS: Record<string, (f: Found) => boolean> = {
  "school-mail-calendar": (f) => f.school,
  "homework-check": (f) => f.school,
  "bills-due": (f) => f.bills,
  "trip-page": (f) => f.travel,
};

/**
 * The profile step's suggestions: only those the scan found a reason for, plus any the person
 * already has; what's already set wins over the default.
 */
async function suggestedAutomations(
  tx: Tx,
  userId: string,
  found: Found,
): Promise<SuggestedAutomation[]> {
  const R = schema.routines;
  const rows = await tx
    .select({ slug: R.templateSlug, status: R.status })
    .from(R)
    .where(and(eq(R.userId, userId), ne(R.status, "deleted")));
  const settings = await mySummarySettings(tx, userId);
  return PROFILE_SUGGESTIONS.flatMap((s) => {
    const t = template(s.slug);
    if (!t) return [];
    const needs = NEEDS[s.slug];
    if (needs && !needs(found) && !rows.some((r) => r.slug === s.slug)) return [];
    const existing = rows.find((r) => r.slug === s.slug);
    const on =
      s.on === "setting"
        ? (settings?.dailySummary ?? true)
        : existing
          ? existing.status === "active"
          : s.on;
    return [
      {
        slug: s.slug,
        name: s.slug === DAILY_SUMMARY ? "6pm summary" : t.name,
        description: t.summary,
        on,
      },
    ];
  });
}

/** Queues a scan (or, with `again`, a new one after a finished or stuck one). */
export async function queueScan(db: Database, userId: string, again = false): Promise<void> {
  await withUser(db, userId, async (tx) => {
    if (again) {
      // A stuck read is given up so a new one can start (one open scan per person).
      await tx
        .update(schema.profileScans)
        .set({ status: "failed", error: "restarted", refs: null })
        .where(
          and(
            eq(schema.profileScans.userId, userId),
            sql`${schema.profileScans.status} in ('reading', 'extracting')`,
            sql`${schema.profileScans.updatedAt} < now() - make_interval(secs => ${STALE_MS / 1000})`,
          ),
        );
    }
    await queueProfileScan(tx, { id: uuidv7(), userId, again });
  });
}

/** Confirm, remove, or put back one of the person's own candidates. */
export async function reviewCandidate(
  db: Database,
  userId: string,
  id: string,
  action: "confirm" | "remove" | "undo",
): Promise<boolean> {
  const status = action === "confirm" ? "confirmed" : action === "remove" ? "removed" : "proposed";
  return withUser(db, userId, (tx) => updateProfileCandidate(tx, id, { status }));
}

/** New fields for a candidate (same kind), which also confirms it. */
export async function editCandidate(
  db: Database,
  userId: string,
  id: string,
  input: unknown,
): Promise<boolean> {
  const parsed = ProfileDetailsSchema.safeParse(input);
  if (!parsed.success) return false;
  return withUser(db, userId, async (tx) => {
    const [row] = await tx
      .select({ kind: schema.profileCandidates.kind })
      .from(schema.profileCandidates)
      .where(eq(schema.profileCandidates.id, id));
    if (!row || row.kind !== parsed.data.kind) return false;
    return updateProfileCandidate(tx, id, { status: "confirmed", details: parsed.data });
  });
}

const FACT_KIND: Record<ProfileKind, typeof schema.memoryFacts.$inferInsert.kind> = {
  child: "relationship",
  partner: "relationship",
  helper: "relationship",
  school: "other",
  platform: "other",
  work: "identity",
  regular_event: "schedule",
  key_contact: "contact",
  upcoming_date: "commitment",
};

const normalise = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();
const statementHash = (text: string) => createHash("sha256").update(normalise(text)).digest("hex");

/**
 * One confirmed item as a private memory fact (ADR-0008): confirmed and vouched for by the
 * person (their click on the profile page is the primary source), with the mail or event it was
 * found in as evidence. Work stays in the no-guess `work` class. An existing live fact with the
 * same sentence is reused.
 */
async function saveFact(
  tx: Tx,
  userId: string,
  candidateId: string,
  d: ProfileDetails,
  now: Date,
): Promise<string> {
  const statement = profileStatement(d);
  const hash = statementHash(statement);
  const F = schema.memoryFacts;
  const [existing] = await tx
    .select({ id: F.id })
    .from(F)
    .where(
      and(
        eq(F.ownerUserId, userId),
        eq(F.statementHash, hash),
        sql`${F.status} in ('proposed','inferred','confirmed')`,
      ),
    )
    .limit(1);
  if (existing) return existing.id;
  const place = {
    ownerUserId: userId,
    householdId: null,
    groupId: null,
    visibility: "private",
  } as const;
  const confirmedId = uuidv7();
  await tx.insert(schema.sourceRefs).values({
    id: confirmedId,
    ...place,
    sourceType: "user_edit",
    sourceId: candidateId,
    trust: "user_direct",
    observedAt: now,
  });
  const factId = uuidv7();
  await tx.insert(F).values({
    id: factId,
    ...place,
    statement,
    statementHash: hash,
    kind: FACT_KIND[d.kind],
    sensitiveClass: d.kind === "work" ? "work" : null,
    status: "confirmed",
    vouchedByUser: true,
    confidence: 0.95,
    observedAt: now,
    lastSeenAt: now,
    lastConfirmedAt: now,
    primarySourceId: confirmedId,
  });
  await tx
    .insert(schema.memoryFactSources)
    .values({ factId, sourceId: confirmedId, evidenceQuote: statement });
  const evidence = await candidateEvidence(tx, candidateId);
  if (evidence) {
    const evidenceId = uuidv7();
    await tx.insert(schema.sourceRefs).values({
      id: evidenceId,
      ...place,
      sourceType: evidence.type === "event" ? "event" : "email",
      sourceId: evidence.id,
      trust: "email",
      observedAt: evidence.at ?? now,
    });
    await tx
      .insert(schema.memoryFactSources)
      .values({ factId, sourceId: evidenceId, evidenceQuote: evidence.quote });
  }
  return factId;
}

/** The automation switches a page sent, limited to the suggestions it shows. */
export function parseSwitches(raw: unknown): Record<string, boolean> {
  const parsed = z.record(z.string(), z.boolean()).safeParse(raw);
  if (!parsed.success) return {};
  const known = new Set(PROFILE_SUGGESTIONS.map((s) => s.slug));
  return Object.fromEntries(Object.entries(parsed.data).filter(([k]) => known.has(k)));
}

export interface SaveResult {
  children: number;
  facts: number;
  automations: number;
}

/**
 * Save: confirmed items become memory facts, confirmed children become child profiles (parents
 * only; matched by name so a second parent doesn't add them twice), and the automations as
 * switched become routines on this person's plan (the 6pm summary is their setting).
 */
export async function saveProfile(
  db: Database,
  userId: string,
  switches: Readonly<Record<string, boolean>>,
  now = new Date(),
): Promise<SaveResult> {
  const result: SaveResult = { children: 0, facts: 0, automations: 0 };
  await withUser(db, userId, async (tx) => {
    const scan = await latestProfileScan(tx);
    if (!scan) return;
    const C = schema.profileCandidates;
    const confirmed = await tx
      .select()
      .from(C)
      .where(and(eq(C.scanId, scan.id), eq(C.status, "confirmed"), isNull(C.savedAt)));
    const [me] = await tx
      .select({ role: schema.householdMembers.role })
      .from(schema.householdMembers)
      .where(eq(schema.householdMembers.userId, userId));
    const parent = me?.role === "admin" || me?.role === "co_admin";
    const family = parent ? await myFamily(tx) : [];
    for (const row of confirmed) {
      const d = ProfileDetailsSchema.safeParse(row.details);
      if (!d.success) continue;
      let memberId: string | null = null;
      if (d.data.kind === "child" && parent) {
        const name = d.data.name.slice(0, 40);
        const known = family.find((m) => m.name.trim().toLowerCase() === name.toLowerCase());
        if (known) memberId = known.id;
        else {
          const id = uuidv7();
          try {
            await saveChildProfile(tx, {
              id,
              name,
              age: d.data.age ?? null,
              schoolLevel: d.data.school_level ?? null,
              colour: null,
            });
            memberId = id;
            family.push({
              id,
              userId: null,
              name,
              role: "child_profile",
              colour: null,
              age: d.data.age ?? null,
              schoolLevel: d.data.school_level ?? null,
              setUp: false,
            });
            result.children += 1;
          } catch (error) {
            if (!(error instanceof FamilyError)) throw error;
          }
        }
      }
      const factId = await saveFact(tx, userId, row.id, d.data, now);
      result.facts += 1;
      await tx.update(C).set({ savedAt: now, memberId, factId }).where(eq(C.id, row.id));
    }
    await tx
      .update(schema.profileScans)
      .set({ savedAt: now })
      .where(eq(schema.profileScans.id, scan.id));
  });

  for (const s of PROFILE_SUGGESTIONS) {
    const on = switches[s.slug];
    if (on === undefined) continue;
    if (s.slug === DAILY_SUMMARY) {
      await withUser(db, userId, (tx) =>
        tx
          .update(schema.householdMembers)
          .set({ dailySummary: on })
          .where(eq(schema.householdMembers.userId, userId)),
      );
      continue;
    }
    const [existing] = await withUser(db, userId, (tx) =>
      tx
        .select({ id: schema.routines.id, status: schema.routines.status })
        .from(schema.routines)
        .where(
          and(
            eq(schema.routines.userId, userId),
            eq(schema.routines.templateSlug, s.slug),
            ne(schema.routines.status, "deleted"),
          ),
        )
        .limit(1),
    );
    if (existing) {
      if ((existing.status === "active") !== on)
        await setAutomationOn(db, userId, existing.id, on, now);
    } else if (on && (await addAutomation(db, userId, s.slug, now))) result.automations += 1;
  }
  return result;
}

/**
 * The family step's prefill (ADR-0021): a partner the person confirmed and saved, if nobody is
 * co-admin yet or invited as one. Children are already child profiles by then.
 */
export async function partnerSuggestion(db: Database, userId: string): Promise<string | null> {
  return withUser(db, userId, async (tx) => {
    const C = schema.profileCandidates;
    const [partner] = await tx
      .select({ details: C.details })
      .from(C)
      .where(and(eq(C.kind, "partner"), eq(C.status, "confirmed"), sql`${C.savedAt} is not null`))
      .orderBy(sql`${C.savedAt} desc`)
      .limit(1);
    const d = ProfileDetailsSchema.safeParse(partner?.details);
    return d.success ? (d.data.name.split(" ")[0]?.slice(0, 40) ?? null) : null;
  });
}

/** For Home: a scan that finished with items still to look at. */
export async function profileReady(db: Database, userId: string): Promise<boolean> {
  return withUser(db, userId, async (tx) => {
    const scan = await latestProfileScan(tx);
    if (!scan || scan.status !== "ready" || scan.savedAt) return false;
    const [row] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(schema.profileCandidates)
      .where(eq(schema.profileCandidates.scanId, scan.id));
    return (row?.n ?? 0) > 0;
  });
}
