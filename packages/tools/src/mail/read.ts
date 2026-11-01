import type { AppAccount, AppsClient } from "../context.js";

/**
 * Reading a mailbox for background runs (school mail, ADR-0024; mail alerts, ADR-0034), in the
 * toolhost (the only service that calls Composio). Each reader returns the messages with their
 * bodies; nothing here is stored.
 */
const BODY_CHARS = 6_000;

export interface ReadMail {
  toolkit: "gmail" | "outlook";
  /** The mailbox's label. */
  account: string;
  messageId: string;
  from: string;
  subject: string;
  body: string;
  link: string | null;
  receivedAt: Date | null;
  /** Outlook's Focused inbox: false for "Other". Gmail: always true (the search leaves tabs out). */
  focused: boolean;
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

/** Gmail messages matching a search, newest first. */
export async function readGmail(
  apps: AppsClient,
  userId: string,
  a: AppAccount,
  query: string,
  max = 25,
): Promise<ReadMail[]> {
  const r = await apps.execute(
    userId,
    "GMAIL_FETCH_EMAILS",
    { query, max_results: max, include_payload: true, verbose: true },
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
        link: `https://mail.google.com/mail/?authuser=${encodeURIComponent(a.label)}#all/${encodeURIComponent(id)}`,
        receivedAt: Number.isNaN(ts) ? null : new Date(ts),
        focused: true,
      },
    ];
  });
}

/** Outlook inbox messages received since `since`, newest first. */
export async function readOutlook(
  apps: AppsClient,
  userId: string,
  a: AppAccount,
  since: Date,
  top = 50,
): Promise<ReadMail[]> {
  const r = await apps.execute(
    userId,
    "OUTLOOK_LIST_MESSAGES",
    {
      folder: "inbox",
      received_date_time_ge: since.toISOString(),
      orderby: ["receivedDateTime desc"],
      top,
    },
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
        link: str(m["webLink"]) || null,
        receivedAt: Number.isNaN(ts) ? null : new Date(ts),
        focused: str(m["inferenceClassification"]).toLowerCase() !== "other",
      },
    ];
  });
}
