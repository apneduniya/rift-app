import { gmailSchoolQuery, schoolMailMatch } from "@rift/core";
import {
  type Database,
  noteSchoolMail,
  type SchoolMailCandidate,
  schoolChildren,
  withUser,
} from "@rift/db";
import type { AppsClient } from "../context.js";
import { mailText, readGmail, readOutlook } from "../mail/read.js";
import { MAIL_TOOLKITS } from "../tools/apps/shared.js";

export { mailText } from "../mail/read.js";

/**
 * Finds a parent's new school mail for one run (ADR-0024), in the toolhost (the only service that
 * calls Composio). Sender/domain/keyword rules decide what is school mail; no model sees anything
 * else. Each email is read once (`school_mail_seen`); the bodies go back to the worker for the
 * run and are never stored.
 */
export const SCHOOL_MAIL_DAYS = 14;
export const SCHOOL_MAIL_PER_RUN = 8;

export interface SchoolMail {
  ref: string;
  from: string;
  subject: string;
  received: string | null;
  label: string;
  body: string;
}

export interface SchoolMailBatch {
  children: Array<{ ref: string; name: string; schoolLevel: string | null }>;
  mails: SchoolMail[];
}

interface Found extends SchoolMailCandidate {
  from: string;
  subject: string;
  body: string;
}

/** The parent's new school mail, up to `SCHOOL_MAIL_PER_RUN`, noted for run `turnId`. */
export async function findSchoolMail(
  db: Database,
  apps: AppsClient,
  userId: string,
  turnId: string,
  now: Date,
): Promise<SchoolMailBatch> {
  // Only addresses the parent shares with the family as items (ADR-0019 sharing): what is filed
  // shows to the other parent and the child. A busy/free address (a work mailbox) is never read.
  const accounts = (await apps.accounts(userId, MAIL_TOOLKITS).catch(() => [])).filter(
    (a) => a.sharing === "family_items",
  );
  const found: Found[] = [];
  for (const a of accounts) {
    const got = await (
      a.toolkit === "outlook"
        ? readOutlook(apps, userId, a, new Date(now.getTime() - SCHOOL_MAIL_DAYS * 86_400_000))
        : readGmail(apps, userId, a, gmailSchoolQuery(SCHOOL_MAIL_DAYS))
    ).catch(() => []);
    for (const m of got) {
      const match = schoolMailMatch(m);
      // Keyed on the connection (ADR-0024): removing the mailbox finds it whatever its label was.
      if (match)
        found.push({
          toolkit: m.toolkit,
          account: m.account,
          messageId: m.messageId,
          from: m.from,
          subject: m.subject,
          body: m.body,
          link: m.link,
          receivedAt: m.receivedAt,
          label: match.label,
          connectionId: a.id ?? null,
        });
    }
  }
  found.sort((x, y) => (y.receivedAt?.getTime() ?? 0) - (x.receivedAt?.getTime() ?? 0));
  return withUser(db, userId, async (tx) => {
    const kids = await schoolChildren(tx);
    if (kids.length === 0 || found.length === 0) return { children: [], mails: [] };
    const noted = await noteSchoolMail(tx, turnId, found, SCHOOL_MAIL_PER_RUN);
    const byKey = new Map(found.map((m) => [`${m.toolkit}|${m.account}|${m.messageId}`, m]));
    return {
      children: kids.map((c, n) => ({
        ref: `c${n + 1}`,
        name: c.name,
        schoolLevel: c.schoolLevel,
      })),
      mails: noted.flatMap((n) => {
        const m = byKey.get(`${n.toolkit}|${n.account}|${n.messageId}`);
        return m
          ? [
              {
                ref: n.ref,
                from: m.from.slice(0, 200),
                subject: m.subject.slice(0, 300),
                received: m.receivedAt?.toISOString() ?? null,
                label: m.label,
                body: mailText(m.body),
              },
            ]
          : [];
      }),
    };
  });
}
