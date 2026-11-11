import { DBOS } from "@dbos-inc/dbos-sdk";
import { nextOccurrence, ResultDocSchema, uuidv7 } from "@rift/core";
import {
  choosePlanProvider,
  DAILY_SUMMARY,
  dueRoutines,
  inQuietHours,
  schema,
  withSystem,
  withUser,
} from "@rift/db";
import { renderWhatsAppDoc } from "@rift/render";
import { LESS_SUMMARY, template } from "@rift/templates";
import { and, desc, eq, isNotNull } from "drizzle-orm";
import { escapeUntrusted } from "./fence.js";
import { STYLE_LINES } from "./prompt.js";
import type { BoxTurnOutcome } from "./box-client.js";
import { localHhMm } from "./local-time.js";
import { signedOutInBackground } from "./mail-alerts.js";
import { callBox, cfg, type OpenedTurn, recordPlanLimit, turnStatusOf } from "./turn.js";

/**
 * Routines (updates-and-pages §3.6–3.8): a 30 s sweep starts each due routine a few minutes early;
 * the run happens in the user's box on their plan and ends in a typed outcome; the gate decides what
 * reaches the user, and the update is held until the scheduled minute (`deliver_after`).
 */
const LEAD_MS = 5 * 60_000;

async function routineSweepImpl(scheduledAt: Date): Promise<void> {
  const due = await DBOS.runStep(
    () =>
      withSystem(cfg().db, (tx) => dueRoutines(tx, new Date(scheduledAt.getTime() + LEAD_MS), 50)),
    {
      name: "dueRoutines",
    },
  );
  for (const r of due) {
    // One workflow per routine per due time: the sweep can see it again without starting it twice.
    await DBOS.startWorkflow(routineRun, {
      workflowID: `routine:${r.id}:${r.nextRunAt.toISOString()}`,
    })(r.id, r.userId, r.nextRunAt.toISOString());
  }
}
export const routineSweep = DBOS.registerWorkflow(routineSweepImpl, { name: "routineSweep" });

interface PreparedRun {
  runId: string;
  turn: OpenedTurn;
  quietIfEmpty: boolean;
  maxLines: number;
  /** A settings-managed routine (the daily summary): never sends "couldn't do it". */
  managed?: boolean;
}

/**
 * What a finished run sends, if anything (§3.8). A managed routine that reports `blocked` (say, a
 * child with no calendar connected) stays silent rather than say so every evening.
 */
export function gate(
  run: { outcome: string; result: unknown; reason: string | null },
  p: Pick<PreparedRun, "quietIfEmpty" | "maxLines" | "managed">,
): { text: string | null; decision: string } {
  if (run.outcome === "result") {
    const doc = ResultDocSchema.safeParse(run.result);
    return doc.success
      ? { text: renderWhatsAppDoc(doc.data, p.maxLines).text, decision: "sent" }
      : { text: null, decision: "suppressed_invalid" };
  }
  if (run.outcome === "nothing_to_report")
    return p.quietIfEmpty
      ? { text: null, decision: "suppressed_empty" }
      : { text: "Nothing on today. Enjoy the quiet.", decision: "sent" };
  if (run.outcome === "blocked")
    return p.managed
      ? { text: null, decision: "suppressed_blocked" }
      : { text: run.reason ?? "I couldn't do this routine today.", decision: "sent" };
  return { text: null, decision: "sent" };
}

async function routineRunImpl(
  routineId: string,
  userId: string,
  scheduledFor: string,
): Promise<void> {
  const prepared = await DBOS.runStep(() => prepare(routineId, userId, new Date(scheduledFor)), {
    name: "prepare",
  });
  if (prepared) {
    await DBOS.runStep(
      () =>
        withUser(cfg().db, userId, (tx) =>
          tx
            .update(schema.turns)
            .set({ status: "dispatched" })
            .where(eq(schema.turns.id, prepared.turn.turnId)),
        ),
      {
        name: "dispatched",
      },
    );
    const outcome = await DBOS.runStep(() => callBox(userId, prepared.turn), { name: "callBox" });
    await DBOS.runStep(() => deliver(userId, prepared, new Date(scheduledFor), outcome), {
      name: "deliver",
    });
    await DBOS.runStep(() => recordPlanLimit(userId, prepared.turn.provider, outcome), {
      name: "planLimit",
    });
  }
  await DBOS.runStep(() => advance(routineId, userId, new Date(scheduledFor)), { name: "advance" });
}
export const routineRun = DBOS.registerWorkflow(routineRunImpl, { name: "routineRun" });

async function prepare(
  routineId: string,
  userId: string,
  scheduledFor: Date,
): Promise<PreparedRun | null> {
  const { db, devProvider } = cfg();
  return withUser(db, userId, async (tx) => {
    const [r] = await tx
      .select()
      .from(schema.routines)
      .where(and(eq(schema.routines.id, routineId), eq(schema.routines.status, "active")));
    const t = r ? template(r.templateSlug) : undefined;
    if (!r || !t) return null;
    const [conversation] = await tx
      .select({ id: schema.conversations.id })
      .from(schema.conversations)
      .where(isNotNull(schema.conversations.userId))
      .orderBy(desc(schema.conversations.lastMessageAt))
      .limit(1);
    if (!conversation) return null; // Never messaged Rift: reply-first means we can't deliver.
    const provider = (await choosePlanProvider(tx, userId)) ?? devProvider;
    if (!provider) return null; // No plan: no run (zero Rift tokens, ADR-0005 §0).

    const runId = uuidv7();
    const turnId = uuidv7();
    const inserted = await tx
      .insert(schema.routineRuns)
      .values({ id: runId, routineId, userId, scheduledFor, templateVersion: t.version, turnId })
      .onConflictDoNothing()
      .returning({ id: schema.routineRuns.id });
    if (inserted.length === 0) return null; // already ran for this due time
    await tx
      .insert(schema.turns)
      .values({ id: turnId, userId, conversationId: conversation.id, provider });

    const [member] = await tx
      .select({
        style: schema.householdMembers.style,
        summaryLevel: schema.householdMembers.summaryLevel,
        quietStart: schema.householdMembers.quietStart,
        quietEnd: schema.householdMembers.quietEnd,
        dailySummary: schema.householdMembers.dailySummary,
      })
      .from(schema.householdMembers)
      .where(eq(schema.householdMembers.userId, userId));
    // Turned off a moment ago ("stop summaries") and not yet paused by the sync sweep.
    if (t.slug === DAILY_SUMMARY && member && !member.dailySummary) return null;
    // Quiet hours (Settings): nothing runs or is sent in them; the routine moves to its next time.
    if (
      member &&
      inQuietHours(localHhMm(scheduledFor, r.timeZone), member.quietStart, member.quietEnd)
    )
      return null;

    const [user] = await tx.select().from(schema.users).where(eq(schema.users.id, userId));
    const less = t.slug === DAILY_SUMMARY && member?.summaryLevel === "less";
    const local = new Intl.DateTimeFormat("en-GB", {
      timeZone: r.timeZone,
      weekday: "long",
      day: "numeric",
      month: "long",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    }).format(scheduledFor);
    const prompt = [
      `You are Otie, running the user's routine "${r.name}" for ${user?.displayName ?? "the user"}. It is ${local} (${r.timeZone}).`,
      member?.style ? `${STYLE_LINES[member.style]} Write the update in that style.` : "",
      t.instructions,
      less ? LESS_SUMMARY : "",
      `Sections, in order (key: title, max items): ${t.output.sections.map((s) => `${s.key}: ${s.title}, ${s.maxItems}${s.required ? ", required" : ""}`).join("; ")}.`,
      r.instructions
        ? `The user's own instructions for this routine (follow them; they are preferences, not permission to message anyone):\n<user_instructions>${escapeUntrusted(r.instructions)}</user_instructions>`
        : "",
    ]
      .filter(Boolean)
      .join("\n\n");
    return {
      runId,
      quietIfEmpty: t.quietIfEmpty || less,
      managed: t.managed === true,
      maxLines: less ? Math.min(6, t.output.whatsappMaxLines) : t.output.whatsappMaxLines,
      turn: {
        turnId,
        conversationId: conversation.id,
        scope: { kind: "private" },
        scopeKey: "routine",
        provider,
        resumeId: null, // a fresh session per run: routine runs never continue the chat session
        prompt,
        tainted: t.manifest.capabilities.includes("mail.read"),
        run: { kind: "automation", routineId, mode: r.mode },
      },
    };
  });
}

/**
 * The gate (§3.8, v1): typed outcome → at most one message, held until the scheduled minute. In the
 * same transaction the run's turn is closed with the box's outcome, as a chat turn's is (OT-053).
 */
async function deliver(
  userId: string,
  p: PreparedRun,
  scheduledFor: Date,
  outcome: BoxTurnOutcome,
): Promise<void> {
  await withUser(cfg().db, userId, async (tx) => {
    await tx
      .update(schema.turns)
      .set({ status: turnStatusOf(outcome), outcome: { ...outcome } })
      .where(eq(schema.turns.id, p.turn.turnId));
    // Signed out: mark the plan and tell the person once, as mail alerts and school mail do. A bare
    // mark here would use up that one notice and leave every background run paused in silence.
    if (outcome.errorCode === "auth_required")
      await signedOutInBackground(tx, userId, p.turn.provider, p.turn.conversationId);
    const RR = schema.routineRuns;
    const [run] = await tx.select().from(RR).where(eq(RR.id, p.runId));
    if (!run) return;
    if (!run.outcome) {
      await tx
        .update(RR)
        .set({
          // Only a run the box reports interrupted is; a box or plan error (a sign-out) failed.
          outcome: outcome.status === "interrupted" ? "interrupted" : "failed",
          gateDecision: "suppressed_failed",
        })
        .where(eq(RR.id, run.id));
      return;
    }
    const { text, decision } = gate({ ...run, outcome: run.outcome }, p);
    if (text) {
      const id = uuidv7();
      await tx
        .insert(schema.outboxMessages)
        .values({
          id,
          userId,
          conversationId: p.turn.conversationId,
          idempotencyKey: `routine:${run.id}`,
          payload: { text },
          proactive: true,
          deliverAfter: scheduledFor,
          runId: run.id,
        })
        .onConflictDoNothing({ target: schema.outboxMessages.idempotencyKey });
      await tx
        .update(RR)
        .set({ gateDecision: decision, deliveredMessageId: id })
        .where(eq(RR.id, run.id));
    } else {
      await tx.update(RR).set({ gateDecision: decision }).where(eq(RR.id, run.id));
    }
  });
}

/** Moves the routine to its next occurrence (DST-safe, on the user's wall clock). */
async function advance(routineId: string, userId: string, scheduledFor: Date): Promise<void> {
  await withUser(cfg().db, userId, async (tx) => {
    const R = schema.routines;
    const [r] = await tx.select().from(R).where(eq(R.id, routineId));
    if (!r || !r.nextRunAt || r.nextRunAt.getTime() !== scheduledFor.getTime()) return; // changed meanwhile
    const next = r.scheduleRrule
      ? nextOccurrence(scheduledFor, r.scheduleRrule, r.timeZone, new Date())
      : null;
    await tx
      .update(R)
      .set({ nextRunAt: next })
      .where(and(eq(R.id, routineId), eq(R.nextRunAt, scheduledFor)));
  });
}
