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

const dayLabel = (d: Date, timeZone: string) =>
  new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone,
  }).format(d);
const timeLabel = (d: Date, timeZone: string) =>
  new Intl.DateTimeFormat("en-GB", { hour: "numeric", minute: "2-digit", hour12: true, timeZone })
    .format(d)
    .replace(":00", "");

export function whenText(
  i: { startsAt: Date; endsAt: Date; allDay: boolean },
  timeZone: string,
): string {
  const day = dayLabel(i.startsAt, timeZone);
  return i.allDay
    ? `${day}, all day`
    : `${day}, ${timeLabel(i.startsAt, timeZone)} to ${timeLabel(i.endsAt, timeZone)}`;
}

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
  };
}

interface HandoverArgs {
  item_id: string;
  title: string;
  when: string;
  to_member_id: string;
  to_name: string;
  owner_name: string;
  /** A child profile (no chat) or the asker: given directly, nobody is messaged. */
  direct: boolean;
  /** They have messaged Otie in their own chat (checked by code). */
  reachable: boolean;
}

export const familyWeekAskHandover = riftTool({
  name: "family_week_ask_handover",
  description:
    "Ask a family member to take an item on Family Week (a pickup, a slot). They get the request in their own chat and become its owner when they say yes; if it's on a calendar it moves to theirs. For a child without a phone, parents give it directly. The user approves on a card first, so call it straight away instead of asking in words.",
  input: z.strictObject({
    item_id: z.string().uuid().describe("item_id from family_week_summary"),
    to: z.string().min(1).max(40).describe("The family member's first name"),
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
      if (item.busy || !item.title)
        return {
          ok: false,
          error: "That's a busy block from a private calendar; it can't be handed over.",
        };
      const wanted = firstName(args.to).toLowerCase();
      const matches = family.filter((m) => firstName(m.name).toLowerCase() === wanted);
      const to = matches[0];
      if (!to || matches.length > 1)
        return {
          ok: false,
          error: `Who? The family is: ${family.map((m) => firstName(m.name)).join(", ")}.`,
        };
      const owner = family.find((m) => m.id === item.ownerMemberId);
      const direct = to.role === "child_profile" || to.userId === ctx.claims.userId;
      return {
        ok: true,
        args: {
          item_id: item.id,
          title: item.title,
          when: whenText(item, ctx.timeZone),
          to_member_id: to.id,
          to_name: firstName(to.name),
          owner_name: owner ? firstName(owner.name) : "someone",
          direct,
          reachable: direct || (await weekMemberReachable(tx, to.id)),
        },
      };
    });
  },
  policy: outward<HandoverArgs>("whatsapp.send", (a) => ({
    recipients: [`member:${a.to_member_id}`],
  })),
  // Nobody is messaged for a direct change; otherwise only someone who has messaged Otie.
  facts: (a) => ({ recipientsHaveMessagedRift: a.reachable }),
  card: (a) =>
    a.direct
      ? `🔁 Give “${a.title}” (${a.when}) to ${a.to_name} on Family Week?`
      : `🔁 Ask ${a.to_name} in their own chat to take “${a.title}” (${a.when}) from ${a.owner_name}?`,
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
        payload: handoverAsk(askerName, a.owner_name, a.title, a.when),
      }),
    );
    switch (outcome) {
      case "asked":
        return ok({
          asked: a.to_name,
          tell_user: `Say you asked ${a.to_name} in their chat and you'll tell them when they answer.`,
        });
      case "assigned":
        return ok({
          owner: a.to_name,
          page: weekUrl(ctx),
          tell_user: "Say it's done, in one line.",
        });
      case "no_chat":
        return fail(
          `${a.to_name} hasn't messaged Otie yet, so I can't ask them. They need to send Otie a message first.`,
        );
      case "same_owner":
        return fail(`It's already ${a.to_name}'s.`);
      case "not_allowed":
        return fail("Only the item's owner or a parent who runs the family can hand it over.");
      default:
        return fail("That item or person isn't on Family Week any more. Use family_week_summary.");
    }
  },
});

/** The ask in the other person's chat. Its text is how the gateway knows a short "yes" is for it. */
export const HANDOVER_ASK = "Can you take it?";

export function handoverAsk(asker: string, owner: string, title: string, when: string) {
  const whose = asker === owner ? "" : ` (${owner}'s)`;
  return {
    text: `${asker} asks: “${title}”${whose}, ${when}. ${HANDOVER_ASK}`,
    choices: [
      { id: "take", label: "Take it" },
      { id: "not-now", label: "Not now" },
    ],
  };
}
