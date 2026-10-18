import { z } from "zod";
import { type AppAccount, type AppsClient, fail, ok, type ToolContext } from "../../context.js";
import type { Prepared } from "../../registry.js";
import { riftTool } from "../../registry.js";
import { formatLocal } from "../../time.js";
import { isGroupTurn, PRIVATE_ONLY } from "../common.js";
import {
  accountError,
  accountInput,
  addresses,
  dataOf,
  eachAccount,
  MAIL_TOOLKITS,
  NOTICE,
  outward,
  ownWrite,
  readAccounts,
  toolkitName,
  untrusted,
  writeAccount,
} from "./shared.js";

/**
 * Mail from every connected Gmail and Outlook account, and drafting and sending as the user
 * (ADR-0010 §1: drafts are internal; sending is `email.send`, which asks with a card unless a
 * grant or the dictated-send check covers it).
 */
interface GmailMessage {
  messageId?: string;
  sender?: string;
  subject?: string;
  messageTimestamp?: string;
  preview?: { body?: string };
  snippet?: string;
}

interface GraphAddress {
  emailAddress?: { name?: string; address?: string };
}

interface OutlookMessage {
  id?: string;
  from?: GraphAddress;
  subject?: string;
  bodyPreview?: string;
  receivedDateTime?: string;
}

interface MailItem {
  account: string;
  app: string;
  id: string | null;
  from: string;
  subject: string;
  preview: string;
  received: string | null;
  at: number;
}

const clean = (s: string | undefined, n: number) =>
  (s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

function listOf<T>(data: unknown, key: string): T[] {
  const v = dataOf(data)[key];
  return Array.isArray(v) ? (v as T[]) : [];
}

/** One mail as read from Gmail or Outlook: headers and a short preview, never the body. */
export interface MailMessage {
  id: string | null;
  from: string;
  subject: string;
  preview: string;
  /** Epoch ms it arrived; 0 when unknown. */
  at: number;
}

/** Where the next page starts: Gmail's page token or Outlook's skip count. */
export type MailCursor = { pageToken: string } | { skip: number };

export type MailPage =
  | { ok: true; messages: MailMessage[]; next: MailCursor | null }
  | { ok: false; error: string; notConnected?: boolean };

const failed = (r: { error: string; notConnected?: boolean }): MailPage => ({
  ok: false,
  error: r.error,
  ...(r.notConnected ? { notConnected: true } : {}),
});

/**
 * One page of an account's inbox from `since` to `now` (newest first on Outlook; Gmail doesn't
 * promise an order), skipping Gmail promotions and social. Shared by `mail_recent` and the
 * profile scan (ADR-0023), so both read mail the same way. `userId` is whose connection it is.
 */
export async function readMailPage(
  apps: AppsClient,
  userId: string,
  account: AppAccount,
  opts: {
    since: Date;
    now: Date;
    pageSize: number;
    search?: string | undefined;
    cursor?: MailCursor | undefined;
  },
): Promise<MailPage> {
  const since = opts.since.getTime();
  if (account.toolkit === "outlook") {
    const skip = opts.cursor && "skip" in opts.cursor ? opts.cursor.skip : 0;
    // Graph can't combine $search with a date filter: search alone, then keep the window here.
    const r = await apps.execute(
      userId,
      "OUTLOOK_LIST_MESSAGES",
      {
        folder: "inbox",
        ...(opts.search
          ? { search: opts.search }
          : {
              received_date_time_ge: opts.since.toISOString(),
              orderby: ["receivedDateTime desc"],
            }),
        top: opts.pageSize,
        ...(skip > 0 ? { skip } : {}),
      },
      account.label,
    );
    if (!r.ok) return failed(r);
    const raw = listOf<OutlookMessage>(r.data, "value");
    const messages = raw.map((m) => ({
      id: m.id ?? null,
      from: clean(
        m.from?.emailAddress?.name
          ? `${m.from.emailAddress.name} <${m.from.emailAddress.address ?? ""}>`
          : m.from?.emailAddress?.address,
        120,
      ),
      subject: clean(m.subject, 200),
      preview: clean(m.bodyPreview, 300),
      at: m.receivedDateTime ? Date.parse(m.receivedDateTime) : 0,
    }));
    return {
      ok: true,
      messages: messages.filter((m) => !m.at || m.at >= since),
      next: raw.length >= opts.pageSize ? { skip: skip + raw.length } : null,
    };
  }
  const days = Math.max(1, Math.ceil((opts.now.getTime() - since) / 86_400_000));
  const query = [`newer_than:${days}d`, "-category:promotions", "-category:social", opts.search]
    .filter(Boolean)
    .join(" ");
  const pageToken = opts.cursor && "pageToken" in opts.cursor ? opts.cursor.pageToken : null;
  const r = await apps.execute(
    userId,
    "GMAIL_FETCH_EMAILS",
    {
      query,
      max_results: opts.pageSize,
      include_payload: false,
      verbose: false,
      ...(pageToken ? { page_token: pageToken } : {}),
    },
    account.label,
  );
  if (!r.ok) return failed(r);
  const messages = listOf<GmailMessage>(r.data, "messages").map((m) => ({
    id: m.messageId ?? null,
    from: clean(m.sender, 120),
    subject: clean(m.subject, 200),
    preview: clean(m.preview?.body ?? m.snippet, 300),
    at: m.messageTimestamp ? Date.parse(m.messageTimestamp) : 0,
  }));
  const next = dataOf(r.data)["nextPageToken"];
  return {
    ok: true,
    messages: messages.filter((m) => !m.at || m.at >= since),
    next: typeof next === "string" && next ? { pageToken: next } : null,
  };
}

async function readMail(
  ctx: ToolContext,
  account: AppAccount,
  hours: number,
  search: string | undefined,
): Promise<{ ok: true; items: MailItem[] } | { ok: false; error: object }> {
  const apps = ctx.apps;
  if (!apps) return { ok: false, error: accountError(account, "not connected", true) };
  const r = await readMailPage(apps, ctx.claims.userId, account, {
    since: new Date(ctx.now.getTime() - hours * 3_600_000),
    now: ctx.now,
    pageSize: 25,
    search,
  });
  if (!r.ok) return { ok: false, error: accountError(account, r.error, r.notConnected) };
  return {
    ok: true,
    items: r.messages.map((m) => ({
      account: account.label,
      app: toolkitName(account.toolkit),
      ...m,
      received: m.at ? formatLocal(new Date(m.at), ctx.timeZone) : null,
    })),
  };
}

export const mailRecent = riftTool({
  name: "mail_recent",
  description:
    "Recent emails (sender, subject, short preview) from every connected Gmail and Outlook inbox, newest first. Skips Gmail promotions and social. Optional search words.",
  input: z.strictObject({
    hours: z.number().int().min(1).max(168).describe("How far back, up to 7 days"),
    search: z.string().max(100).optional().describe("Words to narrow it, e.g. school or invoice"),
    account: z.string().max(320).optional().describe(accountInput("mail")),
  }),
  policy: untrusted("mail.read"),
  async run(ctx: ToolContext, args) {
    if (isGroupTurn(ctx)) return fail(PRIVATE_ONLY);
    const accounts = await readAccounts(ctx, MAIL_TOOLKITS, "Email", args.account);
    if (!accounts.ok) return fail(accounts.error);
    const { items, errors } = await eachAccount(accounts.accounts, (a) =>
      readMail(ctx, a, args.hours, args.search),
    );
    if (items.length === 0 && errors.length === accounts.accounts.length)
      return fail(`Couldn't read email: ${JSON.stringify(errors)}`);
    const emails = items.toSorted((a, b) => b.at - a.at).map(({ at: _at, ...m }) => m);
    return ok({
      notice: NOTICE,
      source: "mail",
      emails,
      ...(errors.length > 0 ? { not_read: errors } : {}),
    });
  },
});

// ---------------------------------------------------------------------------------------------
// Draft and send

const Compose = z.strictObject({
  to: z.array(z.email()).min(1).max(20),
  cc: z.array(z.email()).max(20).optional(),
  bcc: z.array(z.email()).max(20).optional(),
  subject: z.string().max(300),
  body: z.string().min(1).max(20_000).describe("Plain text"),
  account: z.string().max(320).optional().describe(accountInput("mail")),
});

interface Mail {
  account: string;
  toolkit: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  body: string;
}

async function prepareMail(
  ctx: ToolContext,
  args: z.infer<typeof Compose>,
): Promise<Prepared<Mail>> {
  if (isGroupTurn(ctx)) return { ok: false, error: PRIVATE_ONLY };
  const acct = await writeAccount(ctx, MAIL_TOOLKITS, "email", args.account);
  if (!acct.ok) return acct;
  return {
    ok: true,
    args: {
      account: acct.account.label,
      toolkit: acct.account.toolkit,
      to: addresses(args.to),
      cc: addresses(args.cc),
      bcc: addresses(args.bcc),
      subject: args.subject,
      body: args.body,
    },
  };
}

/** Provider arguments for a message, shared by draft and send. */
function message(m: Mail): Record<string, unknown> {
  if (m.toolkit === "outlook")
    return {
      subject: m.subject,
      body: m.body,
      is_html: false,
      ...(m.cc.length ? { cc_emails: m.cc } : {}),
      ...(m.bcc.length ? { bcc_emails: m.bcc } : {}),
    };
  const [first, ...more] = m.to;
  return {
    user_id: "me",
    recipient_email: first,
    ...(more.length ? { extra_recipients: more } : {}),
    ...(m.cc.length ? { cc: m.cc } : {}),
    ...(m.bcc.length ? { bcc: m.bcc } : {}),
    subject: m.subject,
    body: m.body,
    is_html: false,
  };
}

export const mailDraft = riftTool({
  name: "mail_draft",
  description:
    "Save an email as a draft in the user's Gmail or Outlook, for them to review and send themselves.",
  input: Compose,
  prepare: prepareMail,
  policy: ownWrite<Mail>("draft.write"),
  async run(ctx, m) {
    if (!ctx.apps) return fail("Email isn't connected.");
    const outlook = m.toolkit === "outlook";
    const args = outlook
      ? {
          subject: m.subject,
          body: m.body,
          is_html: false,
          to_recipients: m.to,
          ...(m.cc.length ? { cc_recipients: m.cc } : {}),
          ...(m.bcc.length ? { bcc_recipients: m.bcc } : {}),
        }
      : message(m);
    const r = await ctx.apps.execute(
      ctx.claims.userId,
      outlook ? "OUTLOOK_CREATE_DRAFT" : "GMAIL_CREATE_EMAIL_DRAFT",
      args,
      m.account,
    );
    if (!r.ok) return fail(`Couldn't save the draft: ${r.error}`);
    const id = dataOf(r.data)["id"];
    return ok({ drafted: true, id: typeof id === "string" ? id : null, account: m.account });
  },
});

const everyone = (m: Mail) => [...m.to, ...m.cc, ...m.bcc];

export const mailSend = riftTool({
  name: "mail_send",
  description:
    "Send an email as the user from one of their accounts. The user approves a card showing exactly what will be sent first, unless a standing permission covers it.",
  input: Compose,
  prepare: prepareMail,
  policy: outward<Mail>("email.send", (m) => ({
    account: m.account,
    recipients: everyone(m),
  })),
  card: (m) =>
    [
      `✉️ Send from ${m.account}`,
      `To: ${m.to.join(", ")}`,
      ...(m.cc.length ? [`Cc: ${m.cc.join(", ")}`] : []),
      ...(m.bcc.length ? [`Bcc: ${m.bcc.join(", ")}`] : []),
      `Subject: ${m.subject || "(none)"}`,
      "",
      m.body.length > 1500 ? `${m.body.slice(0, 1500)}…` : m.body,
    ].join("\n"),
  // Sent mail can't be taken back: listed on Home as sent, without Undo.
  record: {
    summary: (m) => `Email to ${m.to.join(", ")} from ${m.account}: ${m.subject || "(no subject)"}`,
  },
  async run(ctx, m) {
    if (!ctx.apps) return fail("Email isn't connected.");
    const outlook = m.toolkit === "outlook";
    const r = await ctx.apps.execute(
      ctx.claims.userId,
      outlook ? "OUTLOOK_SEND_EMAIL" : "GMAIL_SEND_EMAIL",
      outlook ? { user_id: "me", to: m.to.join(","), ...message(m) } : message(m),
      m.account,
    );
    if (!r.ok) return fail(`Couldn't send it: ${r.error}`);
    const id = dataOf(r.data)["id"];
    return ok({ sent: true, id: typeof id === "string" ? id : null, from: m.account, to: m.to });
  },
});
