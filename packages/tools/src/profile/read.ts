import { type Database, type ProfileRef, schema, withUser } from "@rift/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { AppAccount, AppsClient } from "../context.js";
import { formatLocal } from "../time.js";
import { readCalendarEvents } from "../tools/apps/calendar.js";
import { type MailCursor, type MailMessage, readMailPage } from "../tools/apps/mail.js";
import { CALENDAR_TOOLKITS, MAIL_TOOLKITS } from "../tools/apps/shared.js";

/**
 * The profile scan's read (ADR-0023): the last 90 days of one person's own mail (headers and a
 * short preview) and their calendars from 90 days back to 60 ahead, through the same readers as
 * `mail_recent` and `calendar_events`. No model is involved. Progress (mails and events read so
 * far) is written as it goes for the live page; the content is returned to the caller only, and
 * what's stored is the ref → id index the report is checked against (ids, never content).
 */
export const SCAN_LIMITS = {
  pastDays: 90,
  aheadDays: 60,
  pageSize: 50,
  mailsPerAccount: 200,
  mails: 300,
  eventsPerAccount: 150,
  events: 200,
  previewChars: 200,
} as const;

/**
 * Each mail and event carries its provider id and connection so the worker can check the
 * model's quotes against the source they cite (ADR-0023 §5); the prompt never shows them.
 */
export interface ScanMail {
  ref: string;
  id: string;
  account: string;
  accountId: string | null;
  from: string;
  subject: string;
  preview: string;
  /** Local date it arrived, e.g. "Mon 14 Sep". */
  date: string;
}

export interface ScanEvent {
  ref: string;
  id: string;
  account: string;
  accountId: string | null;
  title: string;
  when: string;
  location: string | null;
  withPeople: number;
}

export interface ScanDigest {
  mails: ScanMail[];
  events: ScanEvent[];
  accounts: number;
  /** Accounts that couldn't be read (the rest still count). */
  failed: number;
  timeZone: string;
}

type Progress = { mails?: number; events?: number; accounts?: number };

const DAY = 86_400_000;

/**
 * What the suggested automations need to know (ADR-0023): mail that looks like a bill, and mail
 * or events that look like travel. Keywords on the sender, subject and title only.
 */
const BILL =
  /\b(bills?|invoices?|e-?statements?|statement (?:is )?(?:ready|available)|payment (?:due|reminder)|amount due|due date|auto-?debit|giro|premium due|renewal notice|utilities)\b/i;
const TRAVEL =
  /\b(flights?|boarding pass|itinerary|e-?tickets?|booking (?:confirmation|confirmed|reference)|hotel|check-?in|airbnb|agoda|expedia|booking\.com|trip\.com|travel insurance|holiday)\b/i;

async function readAccountMail(
  apps: AppsClient,
  userId: string,
  account: AppAccount,
  now: Date,
  progress: (p: Progress) => Promise<void>,
): Promise<{ ok: boolean; messages: MailMessage[] }> {
  const since = new Date(now.getTime() - SCAN_LIMITS.pastDays * DAY);
  const messages: MailMessage[] = [];
  const seen = new Set<string>();
  let cursor: MailCursor | undefined;
  for (let page = 0; page < 10; page++) {
    const r = await readMailPage(apps, userId, account, {
      since,
      now,
      pageSize: SCAN_LIMITS.pageSize,
      cursor,
    }).catch(() => ({ ok: false as const, error: "request failed" }));
    if (!r.ok) return { ok: page > 0, messages };
    const fresh = r.messages.filter((m) => m.id && !seen.has(m.id));
    for (const m of fresh) if (m.id) seen.add(m.id);
    messages.push(...fresh);
    await progress({ mails: fresh.length });
    if (!r.next || messages.length >= SCAN_LIMITS.mailsPerAccount || fresh.length === 0) break;
    cursor = r.next;
  }
  return { ok: true, messages: messages.slice(0, SCAN_LIMITS.mailsPerAccount) };
}

const dateText = (at: number, timeZone: string) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(new Date(at));

/**
 * Reads the person's sources for scan `scanId` (which must be queued or reading) and moves it to
 * `extracting`, or returns null if the scan isn't theirs or isn't waiting to be read.
 */
export async function readProfileSources(
  db: Database,
  apps: AppsClient,
  userId: string,
  scanId: string,
  now: Date,
): Promise<ScanDigest | null> {
  const S = schema.profileScans;
  const timeZone = await withUser(db, userId, async (tx) => {
    const started = await tx
      .update(S)
      .set({
        status: "reading",
        startedAt: now,
        mailsRead: 0,
        eventsRead: 0,
        accountsRead: 0,
        billMails: 0,
        travelItems: 0,
        error: null,
      })
      .where(and(eq(S.id, scanId), inArray(S.status, ["queued", "reading"])))
      .returning({ id: S.id });
    if (started.length === 0) return null;
    const [user] = await tx.select({ timeZone: schema.users.timeZone }).from(schema.users);
    return user?.timeZone ?? "Asia/Singapore";
  });
  if (!timeZone) return null;

  const progress = (p: Progress) =>
    withUser(db, userId, (tx) =>
      tx
        .update(S)
        .set({
          mailsRead: sql`${S.mailsRead} + ${p.mails ?? 0}`,
          eventsRead: sql`${S.eventsRead} + ${p.events ?? 0}`,
          accountsRead: sql`${S.accountsRead} + ${p.accounts ?? 0}`,
        })
        .where(eq(S.id, scanId)),
    ).then(() => undefined);

  const mailAccounts = await apps.accounts(userId, MAIL_TOOLKITS).catch(() => []);
  const calendarAccounts = await apps.accounts(userId, CALENDAR_TOOLKITS).catch(() => []);
  let failed = 0;

  const mails: Array<MailMessage & { account: string; accountId: string | null }> = [];
  for (const account of mailAccounts) {
    const r = await readAccountMail(apps, userId, account, now, progress);
    if (!r.ok) failed += 1;
    mails.push(
      ...r.messages.map((m) => ({ ...m, account: account.label, accountId: account.id ?? null })),
    );
    await progress({ accounts: 1 });
  }

  const events: Array<ScanEvent & { at: number }> = [];
  const windows = [
    [new Date(now.getTime() - SCAN_LIMITS.pastDays * DAY), now],
    [now, new Date(now.getTime() + SCAN_LIMITS.aheadDays * DAY)],
  ] as const;
  for (const account of calendarAccounts) {
    let read = 0;
    let ok = true;
    for (const [from, to] of windows) {
      const r = await readCalendarEvents(apps, userId, account, from, to, timeZone).catch(() => ({
        ok: false as const,
        error: "request failed",
      }));
      if (!r.ok) {
        ok = false;
        continue;
      }
      for (const e of r.events) {
        if (!e.id || read >= SCAN_LIMITS.eventsPerAccount) continue;
        if (events.some((x) => x.id === e.id && x.account === account.label)) continue;
        read += 1;
        events.push({
          ref: "",
          id: e.id,
          account: account.label,
          accountId: account.id ?? null,
          title: e.title,
          when: e.allDay
            ? `${e.day ?? ""} (all day)`
            : e.start
              ? formatLocal(e.start, timeZone)
              : "",
          location: e.location,
          withPeople: e.withPeople,
          at: e.start?.getTime() ?? 0,
        });
      }
    }
    if (!ok) failed += 1;
    await progress({ events: read, accounts: 1 });
  }

  // Newest mail first; the caps keep the prompt small (headers and previews only).
  const keptMails = mails.toSorted((a, b) => b.at - a.at).slice(0, SCAN_LIMITS.mails);
  const keptEvents = events.toSorted((a, b) => a.at - b.at).slice(0, SCAN_LIMITS.events);
  const refs: Record<string, ProfileRef> = {};
  const digest: ScanDigest = {
    accounts: new Set([...mailAccounts, ...calendarAccounts].map((a) => a.label)).size,
    failed,
    timeZone,
    mails: keptMails.map((m, i) => {
      const ref = `m${i + 1}`;
      refs[ref] = {
        account: m.account,
        accountId: m.accountId,
        type: "mail",
        id: m.id ?? "",
        at: m.at ? new Date(m.at).toISOString() : null,
      };
      return {
        ref,
        id: m.id ?? "",
        account: m.account,
        accountId: m.accountId,
        from: m.from,
        subject: m.subject,
        preview: m.preview.slice(0, SCAN_LIMITS.previewChars),
        date: m.at ? dateText(m.at, timeZone) : "",
      };
    }),
    events: keptEvents.map((e, i) => {
      const ref = `e${i + 1}`;
      refs[ref] = {
        account: e.account,
        accountId: e.accountId,
        type: "event",
        id: e.id,
        at: e.at ? new Date(e.at).toISOString() : null,
      };
      return {
        ref,
        id: e.id,
        account: e.account,
        accountId: e.accountId,
        title: e.title,
        when: e.when,
        location: e.location,
        withPeople: e.withPeople,
      };
    }),
  };
  const billMails = mails.filter((m) => BILL.test(`${m.from} ${m.subject}`)).length;
  const travelItems =
    mails.filter((m) => TRAVEL.test(`${m.from} ${m.subject}`)).length +
    events.filter((e) => TRAVEL.test(`${e.title} ${e.location ?? ""}`)).length;
  const moved = await withUser(db, userId, (tx) =>
    tx
      .update(S)
      .set({ status: "extracting", refs, billMails, travelItems })
      .where(and(eq(S.id, scanId), eq(S.status, "reading")))
      .returning({ id: S.id }),
  );
  return moved.length > 0 ? digest : null;
}
