import { gmailAlertQuery, mailAlertUrgent, senderDomain } from "@rift/core";
import { type Database, type MailAlertCandidate, noteMailAlerts, withUser } from "@rift/db";
import type { AppsClient, UnscopedApp } from "../context.js";
import { MAIL_TOOLKITS } from "../tools/apps/shared.js";
import { mailText, readGmail, readOutlook } from "./read.js";

/**
 * Finds a person's new mail for one mail alert run (ADR-0034), in the toolhost. Every mailbox of
 * theirs is read, work ones included: new mail since the watch started (two days at most), not
 * what they sent, not Gmail's Promotions, Social or Forums tabs or Outlook's Other. Mail already
 * read is skipped. The model runs only when it is worth a box wake-up: the box is awake, or a new
 * email looks urgent (`mailAlertUrgent`), or the oldest has waited an hour. Otherwise nothing is
 * noted and the next check sees the same mail again. The bodies go back to the worker for the run
 * and are never stored.
 */
export const MAIL_ALERTS_PER_RUN = 10;
const WINDOW_MS = 2 * 86_400_000;
const WAIT_MS = 60 * 60_000;

export interface AlertMail {
  ref: string;
  from: string;
  subject: string;
  received: string | null;
  /** `shared`: the mailbox is shared with the family as items; `private`: busy-or-free (work). */
  mailbox: "shared" | "private";
  body: string;
}

export interface AlertMailBatch {
  mails: AlertMail[];
  /** New mail left for a later run (not worth waking the box for yet). */
  waiting: number;
  /**
   * Mailboxes this run found connected without the scope to read mail and marked as needing a
   * reconnect (OT-061), each reported once: the worker tells the person.
   */
  reconnect?: UnscopedApp[];
}

interface Found extends MailAlertCandidate {
  from: string;
  subject: string;
  body: string;
}

const key = (m: { toolkit: string; account: string; messageId: string }) =>
  `${m.toolkit}|${m.account}|${m.messageId}`;

const address = (from: string) => (/<([^>]+)>/.exec(from)?.[1] ?? from).trim().toLowerCase();

export async function findAlertMail(
  db: Database,
  apps: AppsClient,
  input: { userId: string; turnId: string; startedAt: Date; boxAwake: boolean },
  now: Date,
): Promise<AlertMailBatch> {
  const since = new Date(Math.max(input.startedAt.getTime(), now.getTime() - WINDOW_MS));
  // First, so a mailbox without its scope is never read (OT-061); the worker marks it.
  const unscoped = (await apps.unscoped?.(input.userId, MAIL_TOOLKITS).catch(() => [])) ?? [];
  const reconnect = unscoped.length > 0 ? { reconnect: unscoped } : {};
  const skip = new Set(unscoped.map((u) => u.id));
  const accounts = (await apps.accounts(input.userId, MAIL_TOOLKITS, skip).catch(() => [])).filter(
    (a) => !a.id || !skip.has(a.id),
  );
  const found: Found[] = [];
  for (const a of accounts) {
    const got = await (
      a.toolkit === "outlook"
        ? readOutlook(apps, input.userId, a, since)
        : readGmail(apps, input.userId, a, gmailAlertQuery(since))
    ).catch(() => []);
    for (const m of got) {
      if (!m.focused) continue;
      // Gmail's `after:` is in seconds and Outlook's filter inclusive: the watch's start decides.
      if (m.receivedAt && m.receivedAt < since) continue;
      // Their own mail (a note to self, a reply in the thread) needs no alert.
      if (senderDomain(m.from) && address(m.from) === a.label.toLowerCase()) continue;
      found.push({
        toolkit: m.toolkit,
        account: m.account,
        connectionId: a.id ?? null,
        messageId: m.messageId,
        shared: a.sharing === "family_items",
        link: m.link,
        receivedAt: m.receivedAt,
        from: m.from,
        subject: m.subject,
        body: m.body,
      });
    }
  }
  if (found.length === 0) return { mails: [], waiting: 0, ...reconnect };
  // Oldest first: a run reads mail in the order it came (and the note takes 200 at most).
  found.sort((x, y) => (x.receivedAt?.getTime() ?? 0) - (y.receivedAt?.getTime() ?? 0));
  found.splice(200);
  const byKey = new Map(found.map((m) => [key(m), m]));
  return withUser(db, input.userId, async (tx) => {
    const fresh = (
      await noteMailAlerts(tx, input.turnId, found, MAIL_ALERTS_PER_RUN, false)
    ).flatMap((n) => byKey.get(key(n)) ?? []);
    if (fresh.length === 0) return { mails: [], waiting: 0, ...reconnect };
    const worth =
      input.boxAwake ||
      fresh.some((m) => mailAlertUrgent(m)) ||
      fresh.some((m) => m.receivedAt && now.getTime() - m.receivedAt.getTime() >= WAIT_MS);
    if (!worth) return { mails: [], waiting: fresh.length, ...reconnect };
    const noted = await noteMailAlerts(tx, input.turnId, found, MAIL_ALERTS_PER_RUN, true);
    return {
      waiting: 0,
      ...reconnect,
      mails: noted.flatMap((n) => {
        const m = byKey.get(key(n));
        return m && n.ref
          ? [
              {
                ref: n.ref,
                from: m.from.slice(0, 200),
                subject: m.subject.slice(0, 300),
                received: m.receivedAt?.toISOString() ?? null,
                mailbox: m.shared ? ("shared" as const) : ("private" as const),
                body: mailText(m.body, 4_000),
              },
            ]
          : [];
      }),
    };
  });
}
