import { firstOccurrence, uuidv7 } from "@rift/core";
import { schema, withUser } from "@rift/db";
import type { Mode } from "@rift/policy";
import { SUGGESTED, template } from "@rift/templates";
import { and, asc, eq, ne } from "drizzle-orm";
import { z } from "zod";
import { fail, ok } from "../context.js";
import { ownError, type Prepared, riftTool } from "../registry.js";
import { formatLocal } from "../time.js";
import { isGroupTurn, ownDescriptor, PRIVATE_ONLY } from "./common.js";

const R = schema.routines;
const SLUGS = SUGGESTED.map((t) => t.slug) as [string, ...string[]];

/** The daily summary follows the person's settings, so the agent never changes its routine. */
const MANAGED =
  'That is the daily summary. It follows their settings: they can reply "less" or "stop summaries", or change the time in Settings on the Otie website.';
const managed = (slug: string) => template(slug)?.managed === true;

const Schedule = z.strictObject({
  rrule: z
    .string()
    .regex(/^FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)(;[A-Z]+=[A-Z0-9,+-]+)*$/)
    .describe("e.g. FREQ=DAILY or FREQ=WEEKLY;BYDAY=SU"),
  at: z
    .string()
    .regex(/^\d{2}:\d{2}$/)
    .describe("local time HH:mm"),
});

const BAD_SCHEDULE =
  "I couldn't work out that schedule. Use an RRULE like FREQ=WEEKLY;BYDAY=SU and HH:mm.";

/** The routine exactly as it will be saved: what the card shows and what `run` writes. */
interface RoutineChange {
  /** Set when changing an existing routine. */
  routine_id?: string;
  template: string;
  name: string;
  instructions: string | null;
  rrule: string;
  at: string;
  mode: Mode;
}

const MODE_WORDS: Record<Mode, string> = {
  do_it: "do it",
  draft_for_me: "draft for you",
  just_tell_me: "just tell you",
};

/**
 * The card, from the resolved routine: its name, exact schedule, the template it runs (which sets
 * what it reads and writes) and every word of its own instructions, which the run adds on top.
 */
function routineCard(a: RoutineChange): string {
  const t = template(a.template);
  return [
    `🔁 ${a.routine_id ? "Change the routine" : "Set up a routine"} “${a.name}”?`,
    `When: ${a.rrule} at ${a.at}`,
    `Mode: ${MODE_WORDS[a.mode]}`,
    ...(a.template === "custom"
      ? []
      : [`What it does: ${t?.name ?? a.template}. ${t?.summary ?? ""}`]),
    ...(a.instructions === null
      ? []
      : [`Each time, Otie will follow these instructions:\n\n${a.instructions}`]),
  ].join("\n");
}

export const routineUpsert = riftTool({
  name: "routine_upsert",
  description: `Create or change a routine (something Otie does on a schedule and tells the user about). Templates: ${SUGGESTED.map((t) => `${t.slug} (${t.summary})`).join("; ")}. For anything else use "custom" with instructions. Confirm the name, time and what it does back to the user.`,
  input: z.strictObject({
    routine_id: z.string().uuid().optional(),
    template: z.enum(SLUGS).optional(),
    name: z.string().min(1).max(60).optional(),
    schedule: Schedule.optional(),
    instructions: z
      .string()
      .max(1500)
      .optional()
      .describe("What to include, in the user's words. Required for custom."),
    mode: z.enum(["do_it", "draft_for_me", "just_tell_me"]).optional(),
  }),
  /**
   * Resolves the routine exactly as it will be saved (an edit merged onto the existing one), so
   * the card shows the whole of it and a yes is bound to it (ADR-0010 §4).
   */
  async prepare(ctx, args): Promise<Prepared<RoutineChange>> {
    if (isGroupTurn(ctx)) return ownError(PRIVATE_ONLY);
    if (!args.routine_id && !args.template)
      return ownError("Say which template to use, or give routine_id to change one.");
    const existing = args.routine_id
      ? (
          await withUser(ctx.db, ctx.claims.userId, (tx) =>
            tx
              .select()
              .from(R)
              .where(and(eq(R.id, args.routine_id ?? ""), ne(R.status, "deleted"))),
          )
        )[0]
      : undefined;
    if (args.routine_id && !existing) return ownError("No routine with that id. Use routine_list.");
    if (existing && managed(existing.templateSlug)) return ownError(MANAGED);
    const t = template(args.template ?? existing?.templateSlug ?? "custom");
    if (!t) return ownError("Unknown template.");
    const instructions = args.instructions ?? existing?.instructions ?? null;
    if (t.slug === "custom" && !instructions)
      return ownError(
        "A custom routine needs instructions: what should it look at and tell the user?",
      );
    const rrule = args.schedule?.rrule ?? existing?.scheduleRrule ?? t.trigger.rrule;
    const at = args.schedule?.at ?? existing?.scheduleAt ?? t.trigger.at;
    if (!firstOccurrence(rrule, at, ctx.timeZone, ctx.now)) return ownError(BAD_SCHEDULE);
    return {
      ok: true,
      args: {
        ...(existing ? { routine_id: existing.id } : {}),
        template: t.slug,
        name: args.name ?? existing?.name ?? t.name,
        instructions,
        rrule,
        at,
        mode: args.mode ?? existing?.mode ?? t.defaultMode,
      },
    };
  },
  policy: ownDescriptor("reminder.self"),
  // A routine's instructions and schedule are acted on later, by itself: in a tainted turn,
  // saving one asks (OT-010).
  facts: () => ({ standingInstructions: true }),
  card: routineCard,
  async run(ctx, a) {
    const t = template(a.template);
    if (!t) return fail("Unknown template.");
    const next = firstOccurrence(a.rrule, a.at, ctx.timeZone, ctx.now);
    if (!next) return fail(BAD_SCHEDULE);
    // v1 templates only read and report to the user (ADR-0010 §1 "auto"), so a routine the
    // person asked for starts active: in a clean turn, or by their yes to this card. Saved any
    // other way in a tainted turn, it waits, unconfirmed (OT-010).
    const confirmed = !ctx.claims.tainted || ctx.approvalId !== undefined;
    const values = {
      templateSlug: t.slug,
      templateVersion: t.version,
      name: a.name,
      instructions: a.instructions,
      scheduleRrule: a.rrule,
      scheduleAt: a.at,
      timeZone: ctx.timeZone,
      nextRunAt: next,
      mode: a.mode,
      manifest: t.manifest,
      status: confirmed ? ("active" as const) : ("proposed" as const),
      confirmedAt: confirmed ? ctx.now : null,
    };
    const id = a.routine_id ?? uuidv7();
    await withUser(ctx.db, ctx.claims.userId, (tx) =>
      a.routine_id
        ? tx.update(R).set(values).where(eq(R.id, id))
        : tx
            .insert(R)
            .values({ id, userId: ctx.claims.userId, createdByTurn: ctx.claims.turnId, ...values }),
    );
    return ok({
      routine_id: id,
      name: values.name,
      ...(confirmed ? { next_run: formatLocal(next, ctx.timeZone) } : { status: "proposed" }),
      schedule: a.rrule,
      at: a.at,
      mode: values.mode,
    });
  },
});

export const routineList = riftTool({
  name: "routine_list",
  description: "List the user's routines with when they run next.",
  input: z.strictObject({}),
  policy: ownDescriptor("memory.read"),
  async run(ctx) {
    if (isGroupTurn(ctx)) return fail(PRIVATE_ONLY);
    const rows = await withUser(ctx.db, ctx.claims.userId, (tx) =>
      tx.select().from(R).where(ne(R.status, "deleted")).orderBy(asc(R.nextRunAt)),
    );
    return ok({
      routines: rows.map((r) => ({
        id: r.id,
        name: r.name,
        status: r.status,
        schedule: r.scheduleRrule,
        at: r.scheduleAt,
        next_run:
          r.nextRunAt && r.status === "active" ? formatLocal(r.nextRunAt, r.timeZone) : null,
        mode: r.mode,
      })),
    });
  },
});

export const routineControl = riftTool({
  name: "routine_control",
  description: "Pause, resume, delete, or run a routine now (run_now sends it in about a minute).",
  input: z.strictObject({
    routine_id: z.string().uuid(),
    action: z.enum(["pause", "resume", "delete", "run_now"]),
  }),
  policy: ownDescriptor("reminder.self"),
  async run(ctx, args) {
    if (isGroupTurn(ctx)) return fail(PRIVATE_ONLY);
    return withUser(ctx.db, ctx.claims.userId, async (tx) => {
      const [r] = await tx
        .select()
        .from(R)
        .where(and(eq(R.id, args.routine_id), ne(R.status, "deleted")));
      if (!r) return fail("No routine with that id. Use routine_list.");
      if (managed(r.templateSlug)) return fail(MANAGED);
      // Only routine_upsert confirms a routine (with a card in a tainted turn, OT-010).
      if (r.confirmedAt === null && (args.action === "resume" || args.action === "run_now"))
        return fail(
          "That routine isn't confirmed yet. Call routine_upsert with its routine_id to confirm it.",
        );
      if (args.action === "pause")
        await tx.update(R).set({ status: "paused" }).where(eq(R.id, r.id));
      else if (args.action === "delete")
        await tx.update(R).set({ status: "deleted", nextRunAt: null }).where(eq(R.id, r.id));
      else if (args.action === "run_now")
        await tx.update(R).set({ status: "active", nextRunAt: ctx.now }).where(eq(R.id, r.id));
      else {
        const next = firstOccurrence(
          r.scheduleRrule ?? "FREQ=DAILY",
          r.scheduleAt ?? "08:00",
          r.timeZone,
          ctx.now,
        );
        await tx.update(R).set({ status: "active", nextRunAt: next }).where(eq(R.id, r.id));
      }
      return ok({ routine_id: r.id, done: args.action });
    });
  },
});
