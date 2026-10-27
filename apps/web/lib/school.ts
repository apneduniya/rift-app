import "server-only";
import {
  agoText,
  childKeys,
  dueText,
  mergeSchoolItems,
  normaliseFeedUrl,
  SCHOOL_STALE_MS,
  type SchoolEntry,
  type SchoolMerged,
  type SchoolSourceKind,
  schoolNewSince,
  schoolSections,
  uuidv7,
} from "@rift/core";
import {
  type KeyProvider,
  schoolFeedKeysFromEnv,
  schoolFeedUrlHash,
  sealSchoolFeedUrl,
} from "@rift/crypto";
import {
  addSchoolFeed,
  type Database,
  FamilyError,
  type FeedAdd,
  type MemberColour,
  myFamily,
  removeSchoolFeed,
  requestSchoolRefresh,
  schema,
  schoolChildren,
  schoolFeeds,
  schoolItems,
  schoolPortalEntries,
  schoolState,
  type Tx,
  withUser,
} from "@rift/db";
import { eq } from "drizzle-orm";
import { kmsOptions } from "./aws";
import { config } from "./config";

/**
 * The School page (ADR-0024) as plain data: read from stored items through the database's own
 * checks (parents: every child; a child: only their own), never from the sources. Opening it asks
 * for fresh data when the family's last read is over a day old; the worker does the reading.
 */
export interface SchoolCard {
  id: string;
  title: string;
  subject: string | null;
  /** "Due Thu 5 Nov", "Tue 3 Nov, 9 am", "" (undated). */
  when: string;
  badge: "Due" | "Late" | "Done" | "Test" | "Form" | "Grade" | "Notice" | "Date";
  grade: string | null;
  /** "Parents Gateway · only you can sign" for a parent; where to sign for a child. */
  sign: string | null;
  sources: Array<{ label: string; link: string | null; kind: SchoolSourceKind }>;
  /** Where a parent signs a form ("Parents Gateway"); null when it isn't one. */
  signIn: string | null;
  /** "checked 5 min ago". */
  checked: string;
  stale: boolean;
  /** First stored in the last day, after the page's first read (`schoolNewSince`). */
  isNew: boolean;
}

/**
 * One source on the page's Sources panel: a calendar link, a portal read with a Vault login, or
 * school mail and chat items Otie filed. `state`: `ok` read fine, `stale` its last read failed or
 * waits for a login check (the page keeps the last good read), `waiting` not read yet.
 */
export interface SchoolSource {
  name: string;
  state: "ok" | "stale" | "waiting";
  /** "Read 5 min ago", "Last read 2 days ago", "Needs a login check", "Last item 1 h ago". */
  when: string;
}

export interface SchoolChildTab {
  key: string;
  name: string;
  current: boolean;
}

export interface SchoolView {
  child: {
    /** The page's URL key (`/p/school/<key>`). */
    key: string;
    name: string;
    colour: MemberColour | null;
    schoolLevel: string | null;
  };
  /** The viewer is this child (their own page). */
  me: boolean;
  /** Other children's pages (parents only). */
  tabs: SchoolChildTab[];
  parent: boolean;
  updated: string;
  refreshing: boolean;
  /** Calendar links whose last read failed: their items are the last good read. */
  notUpdated: string[];
  /**
   * School portals read with a Vault login (ADR-0025). `needsCheck`: a portal asked for Singpass
   * or a code and nobody has done it yet; the page keeps its last read. `checkId` only for the
   * parent who must do it; `checkBy` (who has the link) only for parents.
   */
  portals: Array<{
    label: string;
    needsCheck: boolean;
    checkId: string | null;
    checkBy: string | null;
    lastRead: string | null;
  }>;
  sources: SchoolSource[];
  sections: {
    dueThisWeek: SchoolCard[];
    late: SchoolCard[];
    /** Marked done by a source, due in the last week or this week. */
    done: SchoolCard[];
    tests: SchoolCard[];
    forms: SchoolCard[];
    grades: SchoolCard[];
    announcements: SchoolCard[];
  };
  empty: boolean;
}

export type SchoolPage = { kind: "page"; view: SchoolView } | { kind: "private" };

const cap = (t: string) => (t[0]?.toUpperCase() ?? "") + t.slice(1);
const first = (name: string) => name.trim().split(/\s+/)[0] || name;

/** Every child's URL key in the viewer's family (stable whoever looks). */
async function keysOf(tx: Tx): Promise<Map<string, string>> {
  const family = await myFamily(tx);
  return childKeys(
    family
      .filter((m) => m.role === "child" || m.role === "child_profile")
      .map((m) => ({ id: m.id, name: m.name })),
  );
}

function badgeOf(i: SchoolMerged): SchoolCard["badge"] {
  if (i.status === "late") return "Late";
  if (i.status === "done") return "Done";
  if (i.kind === "test") return "Test";
  if (i.kind === "form") return "Form";
  if (i.kind === "grade" || i.grade) return "Grade";
  if (i.kind === "assignment") return "Due";
  return i.kind === "announcement" ? "Notice" : "Date";
}

export async function loadSchoolPage(
  db: Database,
  userId: string,
  key: string,
  now: Date,
  /** Home's tile reads without asking for a refresh: only opening the page does (portal reads cost VM starts). */
  opts: { refresh?: boolean } = {},
): Promise<SchoolPage> {
  return withUser(db, userId, async (tx) => {
    const family = await myFamily(tx);
    const me = family.find((m) => m.userId === userId);
    if (!me) return { kind: "private" };
    const keys = await keysOf(tx);
    const visible = await schoolChildren(tx);
    const child = visible.find((c) => keys.get(c.memberId) === key || c.memberId === key);
    if (!child) return { kind: "private" };
    const [user] = await tx
      .select({ timeZone: schema.users.timeZone })
      .from(schema.users)
      .where(eq(schema.users.id, userId));
    const zone = user?.timeZone ?? "Asia/Singapore";
    const rows = await schoolItems(tx, child.memberId);
    const state = await schoolState(tx);
    const feeds = await schoolFeeds(tx, child.memberId);
    const refreshing =
      !state.refreshedAt || now.getTime() - state.refreshedAt.getTime() > SCHOOL_STALE_MS;
    if (refreshing && opts.refresh !== false) await requestSchoolRefresh(tx);
    const parent = me.role === "admin" || me.role === "co_admin";

    const portal = await schoolPortalEntries(tx, child.memberId);
    const merged = mergeSchoolItems(
      [
        ...rows.map((r): SchoolEntry => ({ ...r, childMemberId: child.memberId })),
        ...portal.entries,
      ],
      zone,
    );
    const s = schoolSections(merged, now, zone);
    const newSince = schoolNewSince(
      rows.map((r) => r.firstSeenAt),
      now,
    );
    const card = (i: SchoolMerged): SchoolCard => {
      const when = dueText(i.dueAt, i.allDay, zone, now);
      const badge = badgeOf(i);
      return {
        id: i.ids[0] ?? i.id,
        title: i.title,
        subject: i.subject,
        when:
          when === ""
            ? ""
            : badge === "Due" || badge === "Form"
              ? `Due ${when}`
              : badge === "Late"
                ? `Was due ${when}`
                : when[0]?.toUpperCase() + when.slice(1),
        badge,
        grade: i.grade,
        sign: i.signIn
          ? parent
            ? `${i.signIn} · only you can sign`
            : `${i.signIn} · a parent signs`
          : null,
        sources: i.sources.map((x) => ({ label: x.label, link: x.link, kind: x.kind })),
        signIn: i.signIn,
        checked: agoText(i.seenAt, now).replace("updated", "checked"),
        stale: i.stale,
        isNew: Boolean(newSince && i.firstSeenAt && i.firstSeenAt > newSince),
      };
    };
    const failing = feeds.filter(
      (f) => f.lastErrorAt && (!f.lastOkAt || f.lastErrorAt > f.lastOkAt),
    );
    const read = (at: Date) => agoText(at, now).replace("updated", "read");
    const filed = new Map<string, Date>();
    for (const r of rows)
      if (r.sourceKind !== "calendar") {
        const last = filed.get(r.sourceLabel);
        if (!last || r.seenAt > last) filed.set(r.sourceLabel, r.seenAt);
      }
    const sources: SchoolSource[] = [
      ...portal.portals.map((x): SchoolSource =>
        x.needsCheck
          ? {
              name: x.label,
              state: "stale",
              when: x.lastReadOkAt
                ? `Needs a login check · last ${read(x.lastReadOkAt)}`
                : "Needs a login check",
            }
          : x.lastReadOkAt
            ? { name: x.label, state: "ok", when: cap(read(x.lastReadOkAt)) }
            : { name: x.label, state: "waiting", when: "Not read yet" },
      ),
      ...feeds.map((f): SchoolSource => {
        const name = `${f.host} calendar`;
        if (failing.includes(f))
          return {
            name,
            state: "stale",
            when: f.lastOkAt ? `Couldn't read it · last ${read(f.lastOkAt)}` : "Couldn't read it",
          };
        return f.lastOkAt
          ? { name, state: "ok", when: cap(read(f.lastOkAt)) }
          : { name, state: "waiting", when: "Reading it soon" };
      }),
      ...[...filed].map(([name, at]): SchoolSource => ({
        name,
        state: "ok",
        when: `Last item ${agoText(at, now).replace("updated ", "")}`,
      })),
    ];
    return {
      kind: "page",
      view: {
        child: {
          key: keys.get(child.memberId) ?? child.memberId,
          name: first(child.name),
          colour: (child.colour as MemberColour | null) ?? null,
          schoolLevel: child.schoolLevel,
        },
        tabs: parent
          ? visible.map((c) => ({
              key: keys.get(c.memberId) ?? c.memberId,
              name: first(c.name),
              current: c.memberId === child.memberId,
            }))
          : [],
        me: child.me,
        parent,
        updated: agoText(state.refreshedAt, now),
        refreshing,
        notUpdated: failing.map((f) => `the ${f.host} calendar`),
        portals: portal.portals.map((x) => ({
          label: x.label,
          needsCheck: x.needsCheck,
          checkId: parent ? x.openCheckId : null,
          checkBy: parent ? x.checkBy : null,
          lastRead: x.lastReadOkAt ? agoText(x.lastReadOkAt, now) : null,
        })),
        sources,
        sections: {
          dueThisWeek: s.dueThisWeek.map(card),
          late: s.late.map(card),
          done: s.done.map(card),
          tests: s.tests.map(card),
          forms: s.forms.map(card),
          grades: s.grades.map(card),
          announcements: s.announcements.map(card),
        },
        empty: rows.length === 0 && portal.entries.length === 0,
      },
    };
  });
}

/**
 * Home's School tile (prototype: "1 due · 1 late", and "SLS needs a login check" or "Updated …"),
 * from the stored page: counts of what is due this week and what is late, then the first portal
 * waiting for a login check, else when it was last updated. Chosen 2026-10-22 to match the
 * prototype, for Adarsh to confirm.
 */
export function schoolTile(view: SchoolView): { due: number; late: number; status: string } {
  const check = view.portals.find((x) => x.needsCheck);
  const updated = view.updated.replace(/^updated/, "Updated").replace(/^not/, "Not");
  return {
    due: view.sections.dueThisWeek.length,
    late: view.sections.late.length,
    status: check ? `${check.label} needs a login check` : updated,
  };
}

/** "Refresh": the worker reads the family's school sources within a minute. */
export async function refreshSchool(db: Database, userId: string): Promise<void> {
  await withUser(db, userId, async (tx) => {
    const family = await myFamily(tx);
    if (family.some((m) => m.userId === userId)) await requestSchoolRefresh(tx);
  });
}

// ---------------------------------------------------------------------------------------------
// Settings: calendar links per child (parents only)
// ---------------------------------------------------------------------------------------------

export interface SchoolSettingsChild {
  id: string;
  name: string;
  key: string;
  feeds: Array<{ id: string; host: string; status: string; failing: boolean }>;
}

let keyCache: KeyProvider | null | undefined;
/** The calendar link key (SCHOOL_FEED_KMS_KEY_ID or a dev key); null = calendar links are off. */
export function schoolFeedKeys(): KeyProvider | null {
  keyCache ??= schoolFeedKeysFromEnv(process.env, config().production, kmsOptions());
  return keyCache;
}

/** Parents: every child with their calendar links (host only). Null for anyone else. */
export async function schoolSettings(
  db: Database,
  userId: string,
  now: Date,
): Promise<SchoolSettingsChild[] | null> {
  return withUser(db, userId, async (tx) => {
    const family = await myFamily(tx);
    const me = family.find((m) => m.userId === userId);
    if (!me || (me.role !== "admin" && me.role !== "co_admin")) return null;
    const keys = await keysOf(tx);
    const children = await schoolChildren(tx);
    const out: SchoolSettingsChild[] = [];
    for (const c of children) {
      const feeds = await schoolFeeds(tx, c.memberId);
      out.push({
        id: c.memberId,
        name: first(c.name),
        key: keys.get(c.memberId) ?? c.memberId,
        feeds: feeds.map((f) => {
          const failing = Boolean(f.lastErrorAt && (!f.lastOkAt || f.lastErrorAt > f.lastOkAt));
          return {
            id: f.id,
            host: f.host,
            failing,
            status: failing
              ? "Couldn't read it last time"
              : f.lastOkAt
                ? agoText(f.lastOkAt, now).replace("updated", "read")
                : "Reading it in a minute",
          };
        }),
      });
    }
    return out;
  });
}

export type AddFeedResult =
  { ok: true; status: FeedAdd } | { ok: false; reason: "off" | "bad_link" | "not_allowed" };

/** A parent pastes a link for a child: checked, sealed to its row, stored. */
export async function addFeed(
  db: Database,
  userId: string,
  childMemberId: string,
  raw: string,
  keys: KeyProvider | null = schoolFeedKeys(),
): Promise<AddFeedResult> {
  if (!keys) return { ok: false, reason: "off" };
  const url = normaliseFeedUrl(raw);
  if (!url.ok) return { ok: false, reason: "bad_link" };
  return withUser(db, userId, async (tx) => {
    const [me] = await tx
      .select({ householdId: schema.householdMembers.householdId })
      .from(schema.householdMembers)
      .where(eq(schema.householdMembers.userId, userId));
    if (!me) return { ok: false, reason: "not_allowed" } as const;
    const id = uuidv7();
    const envelope = await sealSchoolFeedUrl(
      keys,
      { id, householdId: me.householdId, childMemberId },
      url.url,
    );
    try {
      const status = await addSchoolFeed(tx, {
        id,
        childMemberId,
        envelope,
        urlHash: schoolFeedUrlHash(me.householdId, url.url),
        host: url.host,
      });
      return { ok: true, status } as const;
    } catch (error) {
      if (error instanceof FamilyError) return { ok: false, reason: "not_allowed" } as const;
      throw error;
    }
  });
}

/** A parent removes a link (and its items). */
export async function removeFeed(db: Database, userId: string, feedId: string): Promise<boolean> {
  return withUser(db, userId, async (tx) => {
    try {
      return await removeSchoolFeed(tx, feedId);
    } catch (error) {
      if (error instanceof FamilyError) return false;
      throw error;
    }
  });
}

/**
 * What a viewer is told about a portal's pending login check, after "needs a login check": the
 * parent who has the link, to use it; another parent, who has it; a child, nothing more.
 */
export function portalCheckHint(
  p: { checkId: string | null; checkBy: string | null },
  parent: boolean,
): string {
  if (p.checkId) return "Check it from the link Otie sent you.";
  if (!parent) return "";
  return p.checkBy
    ? `${p.checkBy} has the link.`
    : "Ask Otie in chat to read it again for a new link.";
}
