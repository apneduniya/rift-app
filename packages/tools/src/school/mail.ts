import { gmailSchoolQuery, schoolMailMatch } from "@rift/core";
import {
  type Database,
  noteSchoolMail,
  type SchoolMailCandidate,
  schoolChildren,
  withUser,
} from "@rift/db";
import type { AppAccount, AppsClient } from "../context.js";
import { MAIL_TOOLKITS } from "../tools/apps/shared.js";

/**
 * Finds a parent's new school mail for one run (ADR-0024), in the toolhost (the only service that
 * calls Composio). Sender/domain/keyword rules decide what is school mail; no model sees anything
 * else. Each email is read once (`school_mail_seen`); the bodies go back to the worker for the
 * run and are never stored.
 */
export const SCHOOL_MAIL_DAYS = 14;
export const SCHOOL_MAIL_PER_RUN = 8;
const BODY_CHARS = 6_000;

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

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** Plain text from an email body (HTML or text): tags, scripts and styles out, spaces folded. */
export function mailText(raw: string, max = BODY_CHARS): string {
  return raw
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(#\d+|[a-z]+);/gi, (m, e: string) =>
      e.startsWith("#")
        ? String.fromCodePoint(Number(e.slice(1)) || 32)
        : (ENTITIES[e.toLowerCase()] ?? m),
    )
    .replace(/[ \t\f\v\r]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim()
    .slice(0, max);
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" ? (v as Record<string, unknown>) : {};
const list = (data: unknown, key: string): unknown[] => {
  const d = rec(data);
  const inner = rec(d["data"]);
  const v = d[key] ?? inner[key];
  return Array.isArray(v) ? v : [];
};

async function gmail(apps: AppsClient, userId: string, a: AppAccount): Promise<Found[]> {
  const r = await apps.execute(
    userId,
    "GMAIL_FETCH_EMAILS",
    {
      query: gmailSchoolQuery(SCHOOL_MAIL_DAYS),
      max_results: 25,
      include_payload: true,
      verbose: true,
    },
    a.label,
  );
  if (!r.ok) return [];
  return list(r.data, "messages").flatMap((raw) => {
    const m = rec(raw);
    const id = str(m["messageId"]);
    if (!id) return [];
    const ts = Date.parse(str(m["messageTimestamp"]));
    return [
      {
        toolkit: "gmail" as const,
        account: a.label,
        messageId: id,
        from: str(m["sender"]),
        subject: str(m["subject"]),
        body: str(m["messageText"]) || str(rec(m["preview"])["body"]) || str(m["snippet"]),
        label: "",
        link: `https://mail.google.com/mail/?authuser=${encodeURIComponent(a.label)}#all/${encodeURIComponent(id)}`,
        receivedAt: Number.isNaN(ts) ? null : new Date(ts),
      },
    ];
  });
}

async function outlook(
  apps: AppsClient,
  userId: string,
  a: AppAccount,
  now: Date,
): Promise<Found[]> {
  const since = new Date(now.getTime() - SCHOOL_MAIL_DAYS * 86_400_000).toISOString();
  const r = await apps.execute(
    userId,
    "OUTLOOK_LIST_MESSAGES",
    { folder: "inbox", received_date_time_ge: since, orderby: ["receivedDateTime desc"], top: 50 },
    a.label,
  );
  if (!r.ok) return [];
  return list(r.data, "value").flatMap((raw) => {
    const m = rec(raw);
    const id = str(m["id"]);
    if (!id) return [];
    const address = rec(rec(m["from"])["emailAddress"]);
    const ts = Date.parse(str(m["receivedDateTime"]));
    return [
      {
        toolkit: "outlook" as const,
        account: a.label,
        messageId: id,
        from: address["name"]
          ? `${str(address["name"])} <${str(address["address"])}>`
          : str(address["address"]),
        subject: str(m["subject"]),
        // Graph's list includes the body unless $select leaves it out; the preview is the fallback.
        body: str(rec(m["body"])["content"]) || str(m["bodyPreview"]),
        label: "",
        link: str(m["webLink"]) || null,
        receivedAt: Number.isNaN(ts) ? null : new Date(ts),
      },
    ];
  });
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
      a.toolkit === "outlook" ? outlook(apps, userId, a, now) : gmail(apps, userId, a)
    ).catch(() => []);
    for (const m of got) {
      const match = schoolMailMatch(m);
      // Keyed on the connection (ADR-0024): removing the mailbox finds it whatever its label was.
      if (match) found.push({ ...m, label: match.label, connectionId: a.id ?? null });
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
