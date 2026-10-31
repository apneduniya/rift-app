import { uuidv7 } from "@rift/core";
import { schema, withUser } from "@rift/db";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { fail, ok } from "../context.js";
import { riftTool } from "../registry.js";
import { formatLocal, toUtc } from "../time.js";
import { isGroupTurn, ownDescriptor, PRIVATE_ONLY } from "./common.js";

const r = schema.reminders;

/** "Pay the maid" and "pay the maid." name the same reminder. */
const words = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

export const reminderSet = riftTool({
  name: "reminder_set",
  description:
    "Remind the user about something at a time. Give 'at' as local time 'YYYY-MM-DDTHH:mm' in the user's time zone. Asking again for the same reminder at the same time returns the one already set (already_set) instead of a second.",
  input: z.strictObject({
    text: z.string().min(1).max(300),
    at: z.string().min(10).max(40),
    repeat: z
      .string()
      .regex(/^FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)(;[A-Z]+=[A-Z0-9,+-]+)*$/)
      .optional()
      .describe("RFC 5545 RRULE, e.g. FREQ=WEEKLY;BYDAY=FR"),
  }),
  policy: ownDescriptor("reminder.self"),
  async run(ctx, args) {
    if (isGroupTurn(ctx)) return fail(PRIVATE_ONLY);
    const due = toUtc(args.at, ctx.timeZone);
    if (!due) return fail("I couldn't read that time. Use 'YYYY-MM-DDTHH:mm'.");
    if (due.getTime() <= ctx.now.getTime())
      return fail("That time has already passed. Ask the user when they meant.");
    const repeat = args.repeat ?? null;
    const asked = words(args.text);
    const id = uuidv7();
    // A request repeated (or retried) for the same time returns the reminder already set.
    const existing = await withUser(ctx.db, ctx.claims.userId, async (tx) => {
      const atThatTime = await tx
        .select({ id: r.id, text: r.text, recurrence: r.recurrence })
        .from(r)
        .where(and(eq(r.status, "scheduled"), eq(r.dueAt, due)));
      const same = atThatTime.find(
        (x) =>
          x.recurrence === repeat &&
          (words(x.text).includes(asked) || asked.includes(words(x.text))),
      );
      if (same) return same;
      await tx.insert(r).values({
        id,
        userId: ctx.claims.userId,
        text: args.text,
        dueAt: due,
        timeZone: ctx.timeZone,
        recurrence: repeat,
        createdByTurn: ctx.claims.turnId,
      });
      return null;
    });
    return ok({
      ...(existing && { already_set: true, text: existing.text }),
      reminder_id: existing?.id ?? id,
      when: formatLocal(due, ctx.timeZone),
      repeats: repeat,
    });
  },
});

export const reminderList = riftTool({
  name: "reminder_list",
  description: "List the user's upcoming reminders.",
  input: z.strictObject({}),
  policy: ownDescriptor("memory.read"),
  async run(ctx) {
    if (isGroupTurn(ctx)) return fail(PRIVATE_ONLY);
    const rows = await withUser(ctx.db, ctx.claims.userId, (tx) =>
      tx.select().from(r).where(eq(r.status, "scheduled")).orderBy(asc(r.dueAt)).limit(20),
    );
    return ok({
      reminders: rows.map((x) => ({
        id: x.id,
        text: x.text,
        when: formatLocal(x.dueAt, x.timeZone),
        repeats: x.recurrence,
      })),
    });
  },
});

export const reminderCancel = riftTool({
  name: "reminder_cancel",
  description: "Cancel one of the user's reminders (id from reminder_list).",
  input: z.strictObject({ reminder_id: z.string().uuid() }),
  policy: ownDescriptor("reminder.self"),
  async run(ctx, args) {
    if (isGroupTurn(ctx)) return fail(PRIVATE_ONLY);
    const rows = await withUser(ctx.db, ctx.claims.userId, (tx) =>
      tx
        .update(r)
        .set({ status: "cancelled" })
        .where(and(eq(r.id, args.reminder_id), eq(r.status, "scheduled")))
        .returning({ id: r.id }),
    );
    return rows.length > 0 ? ok({ cancelled: true }) : fail("No upcoming reminder with that id.");
  },
});
