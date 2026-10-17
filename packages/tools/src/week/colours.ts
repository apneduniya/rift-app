import { MEMBER_COLOUR_HEX, type MemberColourName } from "@rift/core";
import { type Database, weekColourDone, weekColoursDue, withSystem } from "@rift/db";
import { z } from "zod";
import { fail, ok } from "../context.js";
import { type Prepared, riftTool } from "../registry.js";
import { findEvent, type Found } from "../tools/apps/calendar-write.js";
import { dataOf, ownWrite } from "../tools/apps/shared.js";
import type { RunTool } from "./handover-sync.js";

/**
 * Owner colours on the shared calendars (MVP scope Part 6 D; ADR-0022 as built 2026-10-18). When
 * an item gets an explicit owner (a handover, Family Week, Otie's "for"), its event on the
 * calendar takes the owner's colour: a Google event colour, or an Outlook category per member.
 * A write to the person's own calendar with nobody told (`send_updates: none`, attendees
 * untouched): `calendar.write_own`. Never for events with guests: those are skipped and noted.
 * Run by the toolhost during a family's refresh, through `callTool`, as the calendar's owner.
 * Not offered to the model.
 */

/** Outlook categories Otie manages are named "Otie · <first name>"; the person's own stay. */
export const OUTLOOK_CATEGORY_PREFIX = "Otie · ";

/**
 * Outlook's category colours are named presets with no published RGB values
 * (https://learn.microsoft.com/graph/api/resources/outlookcategory, `color`), so each member
 * colour maps to the preset with the nearest name and shade. All eight are different.
 */
export const OUTLOOK_PRESET: Readonly<Record<MemberColourName, string>> = {
  cinnamon: "preset2", // Brown
  sage: "preset21", // DarkOlive
  coral: "preset16", // DarkOrange
  plum: "preset23", // DarkPurple
  sky: "preset7", // Blue
  teal: "preset20", // DarkTeal
  gold: "preset18", // DarkYellow
  rose: "preset9", // Cranberry
};

interface Hsl {
  h: number;
  s: number;
  l: number;
}

function hsl(hex: string): Hsl | null {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  if (!m) return null;
  const [r, g, b] = [m[1], m[2], m[3]].map((v) => parseInt(v ?? "0", 16) / 255) as [
    number,
    number,
    number,
  ];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  const h =
    max === r
      ? 60 * (((g - b) / d) % 6)
      : max === g
        ? 60 * ((b - r) / d + 2)
        : 60 * ((r - g) / d + 4);
  return { h: (h + 360) % 360, s, l };
}

/**
 * How different two colours look for this purpose: mostly hue (Google's event colours are all
 * light and saturated, the member colours deep), then lightness. Greys only match greys.
 */
function distance(a: Hsl, b: Hsl): number {
  const grey = (c: Hsl) => c.s < 0.15;
  if (grey(a) !== grey(b)) return Number.POSITIVE_INFINITY;
  const hue = grey(a) ? 0 : Math.min(Math.abs(a.h - b.h), 360 - Math.abs(a.h - b.h)) / 180;
  return hue + 0.1 * Math.abs(a.l - b.l) + 0.05 * Math.abs(a.s - b.s);
}

/**
 * The Google event colour id nearest to `hex`, from the calendar's own event palette
 * (`GOOGLECALENDAR_COLORS_GET` → `event`: id → { background }). Null if nothing matches.
 */
export function nearestGoogleColour(
  hex: string,
  palette: Readonly<Record<string, { background?: unknown }>>,
): string | null {
  const want = hsl(hex);
  if (!want) return null;
  let best: { id: string; d: number } | null = null;
  for (const [id, c] of Object.entries(palette)) {
    const have = typeof c?.background === "string" ? hsl(c.background) : null;
    if (!have) continue;
    const d = distance(want, have);
    if (!Number.isFinite(d)) continue;
    if (!best || d < best.d || (d === best.d && Number(id) < Number(best.id))) best = { id, d };
  }
  return best?.id ?? null;
}

const COLOURS = Object.keys(MEMBER_COLOUR_HEX) as [MemberColourName, ...MemberColourName[]];

interface ColourArgs extends Found {
  colour: MemberColourName;
  owner: string;
}

export const calendarSetEventColour = riftTool({
  name: "calendar_set_event_colour",
  description:
    "Show a calendar event in a family member's colour (Google event colour, Outlook category). Never for events with guests.",
  input: z.strictObject({
    event_id: z.string().min(1).max(1024),
    account: z.string().min(1).max(320),
    colour: z.enum(COLOURS),
    owner: z.string().min(1).max(40),
  }),
  async prepare(ctx, args): Promise<Prepared<ColourArgs>> {
    // Who else is on the event, from the calendar itself (never assumed).
    const found = await findEvent(ctx, args);
    if (!found.ok) return found;
    return { ok: true, args: { ...found.args, colour: args.colour, owner: args.owner } };
  },
  policy: ownWrite<ColourArgs>("calendar.write_own"),
  async run(ctx, a) {
    // Changing an event with guests can notify them: never done for a colour.
    if (a.others.length > 0) return ok({ skipped: "has_guests" });
    const apps = ctx.apps;
    if (!apps) return fail("Calendar isn't connected.");
    const user = ctx.claims.userId;
    if (a.toolkit === "outlook") {
      const name = `${OUTLOOK_CATEGORY_PREFIX}${a.owner}`.slice(0, 255);
      const color = OUTLOOK_PRESET[a.colour];
      const list = await apps.execute(
        user,
        "OUTLOOK_GET_MASTER_CATEGORIES",
        { user_id: "me" },
        a.account,
      );
      if (!list.ok) return fail(`Couldn't read categories: ${list.error}`);
      const value = dataOf(list.data)["value"];
      const existing = (Array.isArray(value) ? (value as Record<string, unknown>[]) : []).find(
        (c) =>
          typeof c["displayName"] === "string" &&
          c["displayName"].toLowerCase() === name.toLowerCase(),
      );
      if (!existing) {
        // Not fatal: the list may have been paged, so it can exist already (a duplicate name is
        // refused). Outlook shows a category on the event either way.
        await apps.execute(
          user,
          "OUTLOOK_CREATE_MASTER_CATEGORY",
          { user_id: "me", display_name: name, color },
          a.account,
        );
      } else if (existing["color"] !== color && typeof existing["id"] === "string") {
        // The member picked another colour since: their category follows.
        await apps.execute(
          user,
          "OUTLOOK_UPDATE_MASTER_CATEGORY",
          { user_id: "me", category_id: existing["id"], color },
          a.account,
        );
      }
      // `categories` replaces the event's list: keep the person's own, swap Otie's.
      const event = await apps.execute(
        user,
        "OUTLOOK_GET_EVENT",
        { user_id: "me", event_id: a.event_id },
        a.account,
      );
      if (!event.ok) return fail(`Couldn't read the event: ${event.error}`);
      const had = dataOf(event.data)["categories"];
      const own = (Array.isArray(had) ? had : []).filter(
        (c): c is string => typeof c === "string" && !c.startsWith(OUTLOOK_CATEGORY_PREFIX),
      );
      const r = await apps.execute(
        user,
        "OUTLOOK_UPDATE_CALENDAR_EVENT",
        { user_id: "me", event_id: a.event_id, categories: [...own, name] },
        a.account,
      );
      if (!r.ok) return fail(`Couldn't colour the event: ${r.error}`);
      return ok({ coloured: true, id: a.event_id, category: name });
    }
    const colours = await apps.execute(user, "GOOGLECALENDAR_COLORS_GET", {}, a.account);
    if (!colours.ok) return fail(`Couldn't read the calendar's colours: ${colours.error}`);
    const palette = dataOf(colours.data)["event"];
    const colorId =
      palette && typeof palette === "object"
        ? nearestGoogleColour(
            MEMBER_COLOUR_HEX[a.colour],
            palette as Record<string, { background?: unknown }>,
          )
        : null;
    if (!colorId) return fail("The calendar has no event colours.");
    const r = await apps.execute(
      user,
      "GOOGLECALENDAR_PATCH_EVENT",
      { calendar_id: "primary", event_id: a.event_id, color_id: colorId, send_updates: "none" },
      a.account,
    );
    if (!r.ok) return fail(`Couldn't colour the event: ${r.error}`);
    return ok({ coloured: true, id: a.event_id, color_id: colorId });
  },
});

/** At most this many colour writes per family per refresh. */
export const COLOURS_PER_REFRESH = 10;

/**
 * Writes owner colours that aren't on the calendars yet, each as the calendar's owner in their
 * own private chat (as a code-driven turn: never tainted, no model). Each item is written once
 * per owner or colour change: done, skipped (guests) or failed alike, so a broken event isn't
 * retried every refresh. People without a chat are left for later.
 */
export async function paintOwnerColours(
  db: Database,
  run: RunTool,
  householdId: string,
  turnId: string,
): Promise<{ coloured: number; skipped: number; failed: number }> {
  const due = await withSystem(db, (tx) => weekColoursDue(tx, householdId, COLOURS_PER_REFRESH));
  const out = { coloured: 0, skipped: 0, failed: 0 };
  for (const d of due) {
    if (!d.conversationId) continue;
    const r = await run(
      {
        userId: d.userId,
        turnId,
        conversationId: d.conversationId,
        scope: { kind: "private" },
        tainted: false,
        run: { kind: "interactive" },
      },
      "calendar_set_event_colour",
      {
        event_id: d.externalId,
        account: d.account,
        colour: d.colour,
        owner: d.ownerName || "Family",
      },
    ).catch(() => fail("request failed"));
    const skipped = r.ok && (r.data as { skipped?: unknown } | null)?.skipped === "has_guests";
    const note = !r.ok ? "failed" : skipped ? "has_guests" : null;
    if (!r.ok) out.failed += 1;
    else if (skipped) out.skipped += 1;
    else out.coloured += 1;
    await withSystem(db, (tx) => weekColourDone(tx, { itemId: d.itemId, colour: d.colour, note }));
  }
  return out;
}
