import { addDays, localDate } from "./time.js";

/**
 * The School page's pure logic (ADR-0024): which school sources are acceptable (calendar links,
 * school mail), how items from several sources merge, and how the page groups them. Shared by
 * the portal, the toolhost and the worker. No I/O.
 */

export const SCHOOL_KINDS = [
  "assignment",
  "test",
  "form",
  "announcement",
  "grade",
  "event",
] as const;
export type SchoolKind = (typeof SCHOOL_KINDS)[number];
export const SCHOOL_STATUSES = ["due", "late", "done"] as const;
export type SchoolStatus = (typeof SCHOOL_STATUSES)[number];
/** `portal`: read from a school portal with a saved Vault login (ADR-0025), merged at read time. */
export type SchoolSourceKind = "calendar" | "mail" | "chat" | "portal";

/** A page older than this asks for fresh data when someone opens it or asks about it. */
export const SCHOOL_STALE_MS = 24 * 3_600_000;
/** Calendar links per child (a school rarely gives more than two or three). */
export const SCHOOL_FEEDS_PER_CHILD = 5;

// ---------------------------------------------------------------------------------------------
// Calendar links
// ---------------------------------------------------------------------------------------------

export type FeedUrl = { ok: true; url: string; host: string } | { ok: false; reason: string };

const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/**
 * A calendar link a parent pasted, as the URL Otie will fetch: `webcal://` becomes `https://`;
 * only https on the default port, no user name or password in it, a real host name (never an IP
 * address or a single-label name). The fetcher re-checks every address it connects to.
 */
export function normaliseFeedUrl(raw: string): FeedUrl {
  const text = raw.trim();
  if (text.length === 0 || text.length > 2048) return { ok: false, reason: "not_a_link" };
  const swapped = text.replace(/^webcals?:\/\//i, "https://");
  let url: URL;
  try {
    url = new URL(swapped);
  } catch {
    return { ok: false, reason: "not_a_link" };
  }
  if (url.protocol !== "https:") return { ok: false, reason: "https_only" };
  if (url.username || url.password) return { ok: false, reason: "has_login" };
  if (url.port !== "" && url.port !== "443") return { ok: false, reason: "port" };
  const host = url.hostname.toLowerCase();
  if (host.startsWith("[") || IPV4.test(host) || !host.includes(".") || host.endsWith(".local"))
    return { ok: false, reason: "host" };
  url.hash = "";
  return { ok: true, url: url.toString(), host };
}

const LINK = /\b(?:https|webcals?):\/\/[^\s<>"']+/gi;

/** The calendar links in a message (each normalised), in order, without duplicates. */
export function findFeedUrls(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(LINK)) {
    const r = normaliseFeedUrl(m[0].replace(/[),.;!?]+$/, ""));
    if (r.ok && !out.includes(r.url)) out.push(r.url);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// School mail
// ---------------------------------------------------------------------------------------------

interface MailRule {
  platform: string;
  /** What the page shows as the source ("Google Classroom email"). */
  label: string;
  /** Sender domains (the domain itself or any subdomain). */
  domains: readonly string[];
  /** When set, the subject must match too. */
  subject?: RegExp;
}

/**
 * Who sends school mail, by sender domain first. Data, not code paths: add a school platform by
 * adding a row. Parents Gateway's notice emails are unverified (MVP scope Part 7: check with one
 * real parent account), so that row also needs the name in the subject.
 */
export const SCHOOL_MAIL_RULES: readonly MailRule[] = [
  { platform: "classroom", label: "Google Classroom email", domains: ["classroom.google.com"] },
  { platform: "managebac", label: "ManageBac email", domains: ["managebac.com", "managebac.cn"] },
  { platform: "seesaw", label: "Seesaw email", domains: ["seesaw.me", "seesawlearning.com"] },
  { platform: "toddle", label: "Toddle email", domains: ["toddleapp.com"] },
  {
    platform: "firefly",
    label: "Firefly email",
    domains: ["fireflycloud.net", "fireflylearning.com"],
  },
  { platform: "isams", label: "iSAMS email", domains: ["isams.co.uk", "isams.cloud"] },
  {
    platform: "parents_gateway",
    label: "Parents Gateway email",
    domains: ["moe.gov.sg", "moe.edu.sg", "tech.gov.sg"],
    subject: /parents\s*gateway/i,
  },
  {
    platform: "school",
    label: "School email",
    domains: ["moe.edu.sg", "edu.sg", "schools.gov.sg"],
  },
];

/** Subjects that are school mail from any sender (a school's own newsletter tool, say). */
const SCHOOL_SUBJECT =
  /\b(?:school|class|form teacher|homeroom|grade \d+|primary \d|sec(?:ondary)? \d|year \d+|p\d)\b/i;
const SCHOOL_TOPIC =
  /\b(?:newsletter|homework|assignment|consent|permission slip|parent[- ]teacher|ptm|term \d|exam|assessment|excursion|field trip|timetable)\b/i;

export interface SchoolMailMatch {
  platform: string;
  label: string;
}

/** The sender's domain from a From header ("Name <a@b.c>" or "a@b.c"), lower-cased. */
export function senderDomain(from: string): string | null {
  const address = /<([^>]+)>/.exec(from)?.[1] ?? from;
  const at = address.trim().toLowerCase().split("@");
  return at.length === 2 && at[1] ? at[1].replace(/[^a-z0-9.-]/g, "") : null;
}

const inDomain = (domain: string, d: string) => domain === d || domain.endsWith(`.${d}`);

/** Whether a message is school mail, and from which platform. Null for everything else. */
export function schoolMailMatch(mail: { from: string; subject: string }): SchoolMailMatch | null {
  const domain = senderDomain(mail.from);
  if (domain) {
    for (const rule of SCHOOL_MAIL_RULES) {
      if (!rule.domains.some((d) => inDomain(domain, d))) continue;
      if (rule.subject && !rule.subject.test(mail.subject)) continue;
      return { platform: rule.platform, label: rule.label };
    }
  }
  if (SCHOOL_SUBJECT.test(mail.subject) && SCHOOL_TOPIC.test(mail.subject))
    return { platform: "school", label: "School email" };
  return null;
}

/** The Gmail search that finds candidate school mail; `schoolMailMatch` then decides. */
export function gmailSchoolQuery(days: number): string {
  const domains = [...new Set(SCHOOL_MAIL_RULES.flatMap((r) => r.domains))];
  const from = domains.map((d) => `from:${d}`).join(" OR ");
  return `newer_than:${days}d {${from} subject:newsletter subject:homework subject:consent subject:"parents gateway"}`;
}

// ---------------------------------------------------------------------------------------------
// Children in URLs
// ---------------------------------------------------------------------------------------------

/** "Aarav Tan" → "aarav"; letters and digits only, else empty. */
export const childSlug = (name: string): string =>
  (name.trim().split(/\s+/)[0] ?? "")
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 30);

/**
 * Each child's key in `/p/school/<key>`: the first-name slug, or the member id when two children
 * share it (or the name has no plain letters).
 */
export function childKeys(
  children: ReadonlyArray<{ id: string; name: string }>,
): Map<string, string> {
  const count = new Map<string, number>();
  for (const c of children) {
    const s = childSlug(c.name);
    count.set(s, (count.get(s) ?? 0) + 1);
  }
  return new Map(
    children.map((c) => {
      const s = childSlug(c.name);
      return [c.id, s && count.get(s) === 1 ? s : c.id];
    }),
  );
}

/** A `?next=` value for sign-in: `school-<key>`. Keys are slugs or uuids, nothing else. */
export const SCHOOL_NEXT =
  /^school-([a-z0-9]{1,30}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

// ---------------------------------------------------------------------------------------------
// Merging and grouping
// ---------------------------------------------------------------------------------------------

/** An item as stored (one row per source and external id), as the page and the model read it. */
export interface SchoolEntry {
  id: string;
  childMemberId: string;
  kind: SchoolKind;
  title: string;
  subject: string | null;
  dueAt: Date | null;
  allDay: boolean;
  status: SchoolStatus | null;
  grade: string | null;
  /** A form only a parent can sign, and where ("Parents Gateway"). */
  signIn: string | null;
  sourceKind: SchoolSourceKind;
  sourceLabel: string;
  sourceLink: string | null;
  seenAt: Date;
  /**
   * When Otie first stored it (`school_items.first_seen_at`; kept across re-reads). Portal reads
   * have none: they are a snapshot, so they never count as new.
   */
  firstSeenAt?: Date | undefined;
  stale: boolean;
}

/** One thing on the page, with every source that reported it. */
export interface SchoolMerged extends SchoolEntry {
  ids: string[];
  sources: Array<{
    label: string;
    link: string | null;
    seenAt: Date;
    stale: boolean;
    kind: SchoolSourceKind;
  }>;
}

const STATUS_RANK: Record<SchoolStatus, number> = { done: 3, late: 2, due: 1 };
const KIND_RANK: Record<SchoolKind, number> = {
  grade: 6,
  form: 5,
  test: 4,
  assignment: 3,
  announcement: 2,
  event: 1,
};

const titleKey = (t: string) =>
  t
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/**
 * The same piece of work reported by several sources (the calendar link, a guardian summary, a
 * photo of the worksheet) shows once. Key: child, title (case and punctuation ignored) and the
 * local due date. Kind is left out on purpose (the calendar and the mail reader may disagree);
 * the most specific kind wins, and status prefers done, then late, then due.
 */
export function mergeSchoolItems(items: readonly SchoolEntry[], timeZone: string): SchoolMerged[] {
  const groups = new Map<string, SchoolMerged>();
  for (const i of items) {
    const key = `${i.childMemberId}|${titleKey(i.title)}|${i.dueAt ? localDate(i.dueAt, timeZone) : "-"}`;
    const source = {
      label: i.sourceLabel,
      link: i.sourceLink,
      seenAt: i.seenAt,
      stale: i.stale,
      kind: i.sourceKind,
    };
    const g = groups.get(key);
    if (!g) {
      groups.set(key, { ...i, ids: [i.id], sources: [source] });
      continue;
    }
    g.ids.push(i.id);
    if (!g.sources.some((s) => s.label === source.label)) g.sources.push(source);
    if (KIND_RANK[i.kind] > KIND_RANK[g.kind]) g.kind = i.kind;
    if (i.status && (!g.status || STATUS_RANK[i.status] > STATUS_RANK[g.status]))
      g.status = i.status;
    g.subject ??= i.subject;
    g.grade ??= i.grade;
    g.signIn ??= i.signIn;
    if (i.seenAt > g.seenAt) g.seenAt = i.seenAt;
    if (i.firstSeenAt && (!g.firstSeenAt || i.firstSeenAt < g.firstSeenAt))
      g.firstSeenAt = i.firstSeenAt;
    g.stale = g.sources.every((s) => s.stale);
  }
  return [...groups.values()];
}

export interface SchoolSections {
  dueThisWeek: SchoolMerged[];
  late: SchoolMerged[];
  /** Work a source marked done, due in the last week or this week (the page shows it as Done). */
  done: SchoolMerged[];
  tests: SchoolMerged[];
  forms: SchoolMerged[];
  grades: SchoolMerged[];
  announcements: SchoolMerged[];
}

const byDue = (a: SchoolMerged, b: SchoolMerged) =>
  (a.dueAt?.getTime() ?? Number.MAX_SAFE_INTEGER) - (b.dueAt?.getTime() ?? Number.MAX_SAFE_INTEGER);
const bySeenDesc = (a: SchoolMerged, b: SchoolMerged) => b.seenAt.getTime() - a.seenAt.getTime();

/**
 * The page's groups. "Late" only when a source said so (a guardian summary's missing work, a
 * portal): a calendar can't know whether work was handed in, so its past items just drop off.
 * Each item shows in one group: late, then forms, then tests, then grades, then due, then dates
 * and announcements.
 */
export function schoolSections(
  merged: readonly SchoolMerged[],
  now: Date,
  timeZone: string,
): SchoolSections {
  const today = localDate(now, timeZone);
  const weekEnd = addDays(today, 7);
  const day = (d: Date | null) => (d ? localDate(d, timeZone) : null);
  const upcoming = (i: SchoolMerged, days: number) => {
    const d = day(i.dueAt);
    return d !== null && d >= today && d < addDays(today, days);
  };
  const recent = (i: SchoolMerged, days: number) =>
    i.seenAt.getTime() > now.getTime() - days * 86_400_000;
  const s: SchoolSections = {
    dueThisWeek: [],
    late: [],
    done: [],
    tests: [],
    forms: [],
    grades: [],
    announcements: [],
  };
  for (const i of merged) {
    if (i.status === "late") s.late.push(i);
    else if (i.kind === "assignment" && i.status === "done") {
      const d = day(i.dueAt);
      if (d !== null ? d >= addDays(today, -7) && d < weekEnd : recent(i, 8)) s.done.push(i);
    } else if (i.kind === "form") {
      const d = day(i.dueAt);
      if (i.status !== "done" && (d === null || d >= today)) s.forms.push(i);
    } else if (i.kind === "test") {
      if (upcoming(i, 31)) s.tests.push(i);
    } else if (i.kind === "grade" || i.grade) {
      if (recent(i, 31)) s.grades.push(i);
    } else if (i.kind === "assignment") {
      const d = day(i.dueAt);
      if (i.status !== "done" && d !== null && d >= today && d < weekEnd) s.dueThisWeek.push(i);
    } else if (i.dueAt ? upcoming(i, 15) : recent(i, 8)) s.announcements.push(i);
  }
  s.dueThisWeek.sort(byDue);
  s.late.sort(byDue);
  s.done.sort(byDue);
  s.tests.sort(byDue);
  s.forms.sort(byDue);
  s.grades.sort(bySeenDesc);
  s.announcements.sort((a, b) => (a.dueAt && b.dueAt ? byDue(a, b) : bySeenDesc(a, b)));
  return s;
}

/**
 * "New" on the School page (integration doc L6): first stored within the last day (one daily
 * read, ADR-0024). There is no record of when someone last looked, so it never means "since your
 * last visit". The page's very first read isn't new: nothing is marked when everything arrived
 * together. Returns the instant after which an item counts as new, or null for none.
 */
export function schoolNewSince(firstSeen: readonly Date[], now: Date): Date | null {
  if (firstSeen.length === 0) return null;
  const earliest = Math.min(...firstSeen.map((d) => d.getTime()));
  const cutoff = Math.max(now.getTime() - SCHOOL_STALE_MS, earliest + 3_600_000);
  return cutoff < now.getTime() ? new Date(cutoff) : null;
}

/** Classifies a calendar entry by its title and categories (no model). */
export function kindFromText(title: string, categories: readonly string[] = []): SchoolKind {
  const t = `${title} ${categories.join(" ")}`;
  if (/\b(?:test|exam|quiz|assessment|wa\d|sa\d|ca\d|spelling|dictation|mock)\b/i.test(t))
    return "test";
  if (/\b(?:consent|permission|form|slip|sign)\b/i.test(t)) return "form";
  if (/\b(?:due|deadline|submit|submission|homework|assignment|worksheet|project|essay)\b/i.test(t))
    return "assignment";
  return "event";
}

const shortDay = (d: Date, timeZone: string) =>
  new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone })
    .format(d)
    .replace(",", "");
const shortTime = (d: Date, timeZone: string) =>
  new Intl.DateTimeFormat("en-GB", { hour: "numeric", minute: "2-digit", hour12: true, timeZone })
    .format(d)
    .replace(":00", "");

/** "Thu 5 Nov" or "Thu 5 Nov, 4 pm"; "today" and "tomorrow" by name. Empty when undated. */
export function dueText(dueAt: Date | null, allDay: boolean, timeZone: string, now: Date): string {
  if (!dueAt) return "";
  const date = localDate(dueAt, timeZone);
  const today = localDate(now, timeZone);
  const day =
    date === today ? "today" : date === addDays(today, 1) ? "tomorrow" : shortDay(dueAt, timeZone);
  return allDay ? day : `${day}, ${shortTime(dueAt, timeZone)}`;
}
