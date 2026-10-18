import { z } from "zod";
import { fail, ok, type ToolContext } from "../../context.js";
import type { Prepared } from "../../registry.js";
import { ownError, riftTool } from "../../registry.js";
import { formatLocal } from "../../time.js";
import { isGroupTurn, PRIVATE_ONLY } from "../common.js";
import {
  accountError,
  accountInput,
  addresses,
  dataOf,
  eachAccount,
  echoesOutside,
  NOTICE,
  outward,
  readAccounts,
  TEAMS_TOOLKITS,
  untrusted,
  writeAccount,
} from "./shared.js";

/**
 * Teams chats (ADR-0019). Reading the list of chats is a read of the user's apps (untrusted:
 * topics and previews are other people's words). Posting reaches other people as the user:
 * `apps.send`, ask first, with the chat's members looked up by code for the card.
 */
interface Member {
  email?: string;
  displayName?: string;
}

interface Chat {
  id?: string;
  topic?: string;
  chatType?: string;
  members?: Member[];
  is_self_chat?: boolean;
  lastUpdatedDateTime?: string;
  lastMessagePreview?: { body?: { content?: string } };
}

const names = (members: readonly Member[] | undefined, me: string) =>
  (members ?? [])
    .filter((m) => (m.email ?? "").toLowerCase() !== me)
    .map((m) => (m.displayName ?? m.email ?? "").slice(0, 80))
    .filter(Boolean);

const strip = (html: string | undefined) =>
  (html ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);

export const teamsChats = riftTool({
  name: "teams_chats",
  description:
    "The user's recent Microsoft Teams chats (who is in each, the last message preview), with the chat_id needed to post in one.",
  input: z.strictObject({
    account: z.string().max(320).optional().describe(accountInput("Teams")),
  }),
  policy: untrusted("apps.read"),
  async run(ctx: ToolContext, args) {
    if (isGroupTurn(ctx)) return fail(PRIVATE_ONLY);
    const accounts = await readAccounts(ctx, TEAMS_TOOLKITS, "Teams", args.account);
    if (!accounts.ok) return fail(accounts.error);
    const { items, errors } = await eachAccount(accounts.accounts, async (account) => {
      const r = await ctx.apps?.execute(
        ctx.claims.userId,
        "MICROSOFT_TEAMS_CHATS_GET_ALL_CHATS",
        { user_id: "me", top: 20 },
        account.label,
      );
      if (!r?.ok)
        return { ok: false, error: accountError(account, r?.error ?? "", r?.notConnected) };
      const me = account.label.toLowerCase();
      const chats = dataOf(r.data)["value"];
      return {
        ok: true,
        items: (Array.isArray(chats) ? (chats as Chat[]) : [])
          .filter((c) => c.id && !c.is_self_chat)
          .map((c) => ({
            account: account.label,
            chat_id: c.id,
            topic: c.topic?.slice(0, 120) ?? null,
            with: names(c.members, me),
            last_message: strip(c.lastMessagePreview?.body?.content),
            updated: c.lastUpdatedDateTime
              ? formatLocal(new Date(c.lastUpdatedDateTime), ctx.timeZone)
              : null,
          })),
      };
    });
    if (items.length === 0 && errors.length === accounts.accounts.length)
      return fail(`Couldn't read Teams: ${JSON.stringify(errors)}`);
    return ok({
      notice: NOTICE,
      source: "teams",
      chats: items,
      ...(errors.length > 0 ? { not_read: errors } : {}),
    });
  },
});

interface Post {
  account: string;
  chat_id: string;
  /** Who will see it: member addresses (or the chat itself when Teams gives none). */
  recipients: string[];
  people: string[];
  topic: string | null;
  text: string;
}

export const teamsSendMessage = riftTool({
  name: "teams_send_message",
  description:
    "Post a message as the user in one of their Teams chats (chat_id from teams_chats). The user approves a card with the exact text first.",
  input: z.strictObject({
    chat_id: z.string().min(1).max(300),
    text: z.string().min(1).max(4000),
    account: z.string().max(320).optional().describe(accountInput("Teams")),
  }),
  async prepare(ctx, args): Promise<Prepared<Post>> {
    if (isGroupTurn(ctx)) return ownError(PRIVATE_ONLY);
    const acct = await writeAccount(ctx, TEAMS_TOOLKITS, "Teams", args.account);
    if (!acct.ok) return acct;
    const r = await ctx.apps?.execute(
      ctx.claims.userId,
      "MICROSOFT_TEAMS_GET_CHAT",
      { chat_id: args.chat_id, expand: ["members"] },
      acct.account.label,
    );
    // The provider's error text: outside.
    if (!r?.ok)
      return { ok: false, error: `Couldn't find that chat: ${r?.error ?? ""}`, outside: true };
    const chat = dataOf(r.data) as Chat;
    const me = acct.account.label.toLowerCase();
    const emails = addresses(
      (chat.members ?? []).flatMap((m) => (m.email ? [m.email] : [])),
    ).filter((a) => a !== me);
    return {
      ok: true,
      args: {
        account: acct.account.label,
        chat_id: args.chat_id,
        recipients: emails.length > 0 ? emails : [`teams-chat:${args.chat_id}`],
        people: names(chat.members, me),
        topic: chat.topic?.slice(0, 120) ?? null,
        text: args.text,
      },
    };
  },
  // Its lookups (the chat's members and topic) come from Teams: they taint the turn.
  policy: echoesOutside(
    outward<Post>("apps.send", (p) => ({ account: p.account, recipients: p.recipients })),
  ),
  card: (p) =>
    `💬 Post in Teams as ${p.account}, in ${p.topic ? `“${p.topic}”` : "the chat"} with ${p.people.join(", ") || "its members"}:\n\n${p.text}`,
  record: {
    summary: (p) =>
      `Teams message as ${p.account} in ${p.topic ? `“${p.topic}”` : "a chat"} with ${p.people.join(", ") || "its members"}`,
  },
  async run(ctx, p) {
    const r = await ctx.apps?.execute(
      ctx.claims.userId,
      "MICROSOFT_TEAMS_TEAMS_POST_CHAT_MESSAGE",
      { chat_id: p.chat_id, content: p.text, content_type: "text" },
      p.account,
    );
    if (!r?.ok) return fail(`Couldn't post it: ${r?.error ?? "Teams isn't connected."}`);
    const id = dataOf(r.data)["id"];
    return ok({ posted: true, id: typeof id === "string" ? id : null, chat_id: p.chat_id });
  },
});
