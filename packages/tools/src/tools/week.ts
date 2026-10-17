import {
  addDays,
  agoText,
  APP_TOOLKITS,
  freeParents,
  isPickup,
  localDate,
  toUtc,
  uuidv7,
  WEEK_STALE_MS,
  type WeekMember,
  weekFlags,
  whenText,
  handoverAskMessage,
  handoverTakeMessage,
} from "@rift/core";
import {
  askWeekHandover,
  type FamilyMemberRow,
  myFamily,
  requestWeekRefresh,
  type Tx,
  type WeekItemRow,
  weekItems,
  weekMemberReachable,
  weekSources,
  weekState,
  withUser,
} from "@rift/db";
import { z } from "zod";
import { fail, ok, type ToolContext } from "../context.js";
import { type Prepared, riftTool } from "../registry.js";
import { isGroupTurn, PRIVATE_ONLY } from "./common.js";
import { NOTICE, outward, untrusted } from "./apps/shared.js";

/**
 * Family Week for the model (ADR-0022): a summary read from the stored week (no app calls, as the
 * asking member may see it), and "ask someone to take a slot", which goes to that person's own
 * chat after the asker's yes on a card (`whatsapp.send`, ADR-0010).
 */
const DAY = 86_400_000;

export const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;

const asMembers = (family: readonly FamilyMemberRow[]): WeekMember[] =>
  family.map((m) => ({ id: m.id, name: firstName(m.name), role: m.role, colour: m.colour }));

/** The page link, on the portal (people open it signed in). */
export const weekUrl = (ctx: ToolContext): string | null =>
  ctx.portalUrl ? `${ctx.portalUrl.replace(/\/$/, "")}/p/week` : null;

/** The window the model may ask about: from yesterday up to four weeks ahead. */
function window(ctx: ToolContext, from: string, days: number) {
  const start = toUtc(`${from}T00:00`, ctx.timeZone);
  const end = toUtc(`${addDays(from, days)}T00:00`, ctx.timeZone);
  return start && end ? { start, end } : null;
}

async function loadWeek(tx: Tx, start: Date, end: Date) {
  const family = await myFamily(tx);
  const items = (await weekItems(tx, start, end)).filter((i) => i.removedAt === null);
  return { family, members: asMembers(family), items };
}

export const familyWeekSummary = riftTool({
  name: "family_week_summary",
  description:
    "The family's week as Family Week shows it: every member's calendars (busy-only accounts show just 'busy'), each item's owner, clashes and pickups nobody can do, and the page link. Use for 'what does this week look like', who's doing what, or before suggesting a handover.",
  input: z.strictObject({
    from: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional()
      .describe("First day YYYY-MM-DD; defaults to today"),
    days: z.number().int().min(1).max(7).optional().describe("How many days; defaults to 7"),
  }),
  policy: untrusted("calendar.read"),
  async run(ctx, args) {
    if (isGroupTurn(ctx)) return fail(PRIVATE_ONLY);
    const from = args.from ?? localDate(ctx.now, ctx.timeZone);
    const w = window(ctx, from, args.days ?? 7);
    if (!w) return fail("Use a date YYYY-MM-DD.");
    return withUser(ctx.db, ctx.claims.userId, async (tx) => {
      const family = await myFamily(tx);
      if (!family.some((m) => m.userId === ctx.claims.userId))
        return fail("They're not in a family on Otie yet, so there's no Family Week.");
      const { members, items } = await loadWeek(tx, w.start, w.end);
      const state = await weekState(tx);
      const sources = await weekSources(tx);
      const stale =
        !state.refreshedAt || ctx.now.getTime() - state.refreshedAt.getTime() > WEEK_STALE_MS;
      if (stale) await requestWeekRefresh(tx);
      const name = new Map(members.map((m) => [m.id, m.name]));
      const who = (id: string | null) => (id ? (name.get(id) ?? "someone") : "someone");
      const flags = weekFlags(items, members);
      const byId = new Map(items.map((i) => [i.id, i]));
      return ok({
        notice: NOTICE,
        page: weekUrl(ctx),
        updated: agoText(state.refreshedAt, ctx.now),
        ...(stale ? { refreshing: true } : {}),
        ...(sources.some((s) => s.lastErrorAt && (!s.lastOkAt || s.lastErrorAt > s.lastOkAt))
          ? {
              not_updated: sources
                .filter((s) => s.lastErrorAt && (!s.lastOkAt || s.lastErrorAt > s.lastOkAt))
                .map((s) => `${who(s.memberId)}'s ${APP_TOOLKITS[s.toolkit]?.name ?? "calendar"}`),
            }
          : {}),
        items: items.map((i) => itemOut(i, who, ctx.timeZone)),
        flags: flags.map((f) => {
          const pair = f.itemIds.flatMap((id) => byId.get(id) ?? []);
          const target = pair.find((i) => isPickup(i.title)) ?? pair[0];
          return {
            kind: f.kind,
            who: who(f.memberId),
            item_ids: f.itemIds,
            when: target ? whenText(target, ctx.timeZone) : "",
            ...(f.kind === "pickup_gap" && target
              ? { free_to_take_it: freeParents(target, items, members).map((m) => m.name) }
              : {}),
          };
        }),
      });
    });
  },
});

function itemOut(i: WeekItemRow, who: (id: string | null) => string, timeZone: string) {
  return {
    item_id: i.id,
    when: whenText(i, timeZone),
    title: i.busy ? "busy" : (i.title ?? ""),
    owner: who(i.ownerMemberId),
    ...(i.previousOwnerMemberId ? { was: who(i.previousOwnerMemberId) } : {}),
    ...(i.otieSource ? { added_by_otie: i.otieSource } : {}),
    calendar: `${who(i.sourceMemberId)}'s ${APP_TOOLKITS[i.toolkit]?.name ?? "calendar"}`,
    ...(i.stale ? { not_updated: true } : {}),
    // Their own busy/free calendar: the family sees only "busy".
    ...(!i.shared && !i.busy ? { only_you_see_the_title: true } : {}),
  };
}

interface HandoverArgs {
  item_id: string;
  title: string;
  when: string;
  /** Who will own it (the asker themselves for "I'll take it"). */
  to_member_id: string;
  to_name: string;
  owner_name: string;
  /** The person whose yes it waits for: the new owner, or the current owner for a take. */
  ask_member_id: string;
  ask_name: string;
  /** "I'll take it": the asker asks the current owner for it. */
  take: boolean;
  /**
   * "I'll take it" for an event on the owner's own calendar: the ask tells them it moves off
   * theirs, and their "Give it" covers that removal (ADR-0022 as built, Adarsh 2026-10-18).
   */
  moves_off_owner: boolean;
  /** A child profile (no chat) is involved: a parent changes it directly, nobody is messaged. */
  direct: boolean;
  /**
   * It's on the asker's own calendar and goes to someone else's: the card says it comes off
   * theirs, and this yes covers that removal once the other person accepts (ADR-0010 as built).
   */
  moves_off_mine: boolean;
  /** The person asked has messaged Otie in their own chat (checked by code). */
  reachable: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const familyWeekAskHandover = riftTool({
  name: "family_week_ask_handover",
  description:
    "Ask a family member to take an item on Family Week (a pickup, a slot), or, with the user's own name, ask the item's owner to give it to the user. The person asked gets the request in their own chat; on their yes the owner and colour change and, if it's on a calendar, it moves to the new owner's. For a child without a phone, parents change it directly. The user approves on a card first, so call it straight away instead of asking in words.",
  input: z.strictObject({
    item_id: z.string().uuid().describe("item_id from family_week_summary"),
    to: z
      .string()
      .min(1)
      .max(40)
      .describe("The family member's first name (the user's own name to take it themselves)"),
  }),
  async prepare(ctx, args): Promise<Prepared<HandoverArgs>> {
    if (isGroupTurn(ctx)) return { ok: false, error: PRIVATE_ONLY };
    return withUser(ctx.db, ctx.claims.userId, async (tx) => {
      const { family, items } = await loadWeek(
        tx,
        new Date(ctx.now.getTime() - DAY),
        new Date(ctx.now.getTime() + 29 * DAY),
      );
      const item = items.find((i) => i.id === args.item_id);
      if (!item)
        return { ok: false, error: "No such item on Family Week. Use family_week_summary." };
      if (item.busy || !item.shared || !item.title)
        return {
          ok: false,
          error: "That's a busy block from a private calendar; it can't be handed over.",
        };
      // The portal names the member by id (two people can share a first name); the model by name.
      const wanted = firstName(args.to).toLowerCase();
      const matches = UUID.test(args.to)
        ? family.filter((m) => m.id === args.to.toLowerCase())
        : family.filter((m) => firstName(m.name).toLowerCase() === wanted);
      const to = matches[0];
      if (!to || matches.length > 1)
        return {
          ok: false,
          error: `Who? The family is: ${family.map((m) => firstName(m.name)).join(", ")}.`,
        };
      const me = family.find((m) => m.userId === ctx.claims.userId);
      const owner = family.find((m) => m.id === item.ownerMemberId);
      if (!me || !owner) return { ok: false, error: "You're not in this family on Otie." };
      if (to.id === owner.id) return { ok: false, error: `It's already ${firstName(to.name)}'s.` };
      const take = to.id === me.id;
      const ask = take ? owner : to;
      const direct = ask.role === "child_profile" || !ask.userId;
      return {
        ok: true,
        args: {
          item_id: item.id,
          title: item.title,
          when: whenText(item, ctx.timeZone),
          to_member_id: to.id,
          to_name: firstName(to.name),
          owner_name: firstName(owner.name),
          ask_member_id: ask.id,
          ask_name: firstName(ask.name),
          take,
          direct,
          moves_off_mine: !take && !direct && item.mine,
          moves_off_owner: take && !direct && item.sourceMemberId === owner.id,
          reachable: direct || (await weekMemberReachable(tx, ask.id)),
        },
      };
    });
  },
  policy: outward<HandoverArgs>("whatsapp.send", (a) => ({
    recipients: [`member:${a.ask_member_id}`],
  })),
  // Nobody is messaged for a direct change; otherwise only someone who has messaged Otie.
  facts: (a) => ({ recipientsHaveMessagedRift: a.reachable }),
  card: (a) => {
    if (a.direct)
      return a.take
        ? `🔁 Take “${a.title}” (${a.when}) from ${a.owner_name} on Family Week?`
        : `🔁 Give “${a.title}” (${a.when}) to ${a.to_name} on Family Week?`;
    if (a.take)
      return `🔁 Ask ${a.ask_name} in their own chat to give you “${a.title}” (${a.when})?`;
    const from = a.moves_off_mine ? "you" : a.owner_name;
    const move = a.moves_off_mine
      ? `\nIf they say yes, it moves to their calendar and comes off yours.`
      : "";
    return `🔁 Ask ${a.to_name} in their own chat to take “${a.title}” (${a.when}) from ${from}?${move}`;
  },
  async run(ctx, a) {
    const asker = await withUser(ctx.db, ctx.claims.userId, async (tx) =>
      (await myFamily(tx)).find((m) => m.userId === ctx.claims.userId),
    );
    const askerName = asker ? firstName(asker.name) : "Someone in your family";
    const outcome = await withUser(ctx.db, ctx.claims.userId, (tx) =>
      askWeekHandover(tx, {
        id: uuidv7(),
        itemId: a.item_id,
        toMemberId: a.to_member_id,
        outboxId: uuidv7(),
        payload: a.take
          ? handoverTakeMessage(askerName, a.title, a.when, a.moves_off_owner)
          : handoverAskMessage(askerName, a.owner_name, a.title, a.when),
        // The yes being acted on (a card in chat, or a click on Family Week), if any.
        approvalId: ctx.approvalId ?? null,
      }),
    );
    switch (outcome) {
      case "asked":
        return ok({
          asked: a.ask_name,
          tell_user: `Say you asked ${a.ask_name} in their chat and you'll tell them when they answer.`,
        });
      case "assigned":
        return ok({
          owner: a.to_name,
          page: weekUrl(ctx),
          tell_user: "Say it's done, in one line.",
        });
      case "no_chat":
        return fail(
          `${a.ask_name} hasn't messaged Otie yet, so I can't ask them. They need to send Otie a message first.`,
        );
      case "same_owner":
        return fail(`It's already ${a.to_name}'s.`);
      case "not_allowed":
        return fail(
          a.take
            ? "Only a parent who runs the family can take a child's item."
            : "Only the item's owner or a parent who runs the family can hand it over.",
        );
      default:
        return fail("That item or person isn't on Family Week any more. Use family_week_summary.");
    }
  },
});
