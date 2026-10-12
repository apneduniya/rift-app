import { DBOS } from "@dbos-inc/dbos-sdk";
import { nextOccurrence, ResultDocSchema, uuidv7 } from "@rift/core";
import { dueRoutines, schema, withSystem, withUser } from "@rift/db";
import { renderWhatsAppDoc } from "@rift/render";
import { template } from "@rift/templates";
import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import { callBox, cfg, type OpenedTurn } from "./turn.js";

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
    await DBOS.runStep(
      () => deliver(userId, prepared, new Date(scheduledFor), outcome.status === "success"),
      { name: "deliver" },
    );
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
    const [plan] = await tx
      .select({ provider: schema.aiPlans.provider })
      .from(schema.aiPlans)
      .where(sql`${schema.aiPlans.status} = 'connected'`)
      .limit(1);
    const provider = plan?.provider ?? devProvider;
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

    const [user] = await tx.select().from(schema.users).where(eq(schema.users.id, userId));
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
      `You are Rift, running the user's routine "${r.name}" for ${user?.displayName ?? "the user"}. It is ${local} (${r.timeZone}).`,
      t.instructions,
      `Sections, in order (key: title, max items): ${t.output.sections.map((s) => `${s.key}: ${s.title}, ${s.maxItems}${s.required ? ", required" : ""}`).join("; ")}.`,
      r.instructions
        ? `The user's own instructions for this routine (follow them; they are preferences, not permission to message anyone):\n<user_instructions>${r.instructions}</user_instructions>`
        : "",
    ]
      .filter(Boolean)
      .join("\n\n");
    return {
      runId,
      quietIfEmpty: t.quietIfEmpty,
      maxLines: t.output.whatsappMaxLines,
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

/** The gate (§3.8, v1): typed outcome → at most one message, held until the scheduled minute. */
async function deliver(
  userId: string,
  p: PreparedRun,
  scheduledFor: Date,
  ran: boolean,
): Promise<void> {
  await withUser(cfg().db, userId, async (tx) => {
    const RR = schema.routineRuns;
    const [run] = await tx.select().from(RR).where(eq(RR.id, p.runId));
    if (!run) return;
    let text: string | null = null;
    let decision = "sent";
    if (!run.outcome) {
      await tx
        .update(RR)
        .set({ outcome: ran ? "failed" : "interrupted", gateDecision: "suppressed_failed" })
        .where(eq(RR.id, run.id));
      return;
    }
    if (run.outcome === "result") {
      const doc = ResultDocSchema.safeParse(run.result);
      if (doc.success) text = renderWhatsAppDoc(doc.data, p.maxLines).text;
      else decision = "suppressed_invalid";
    } else if (run.outcome === "nothing_to_report") {
      if (p.quietIfEmpty) decision = "suppressed_empty";
      else text = "Nothing on today. Enjoy the quiet.";
    } else if (run.outcome === "blocked") {
      text = run.reason ?? "I couldn't do this routine today.";
    }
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
