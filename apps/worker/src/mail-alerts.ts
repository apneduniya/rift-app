import { createHash } from "node:crypto";
import { join } from "node:path";
import { DBOS } from "@dbos-inc/dbos-sdk";
import { APP_TOOLKITS, connectLinkUrl, uuidv7 } from "@rift/core";
import {
  choosePlanProvider,
  finishMailAlerts,
  inQuietHours,
  type MailAlertMessage,
  mailAlertsNotified,
  mailAlertsOutbox,
  mailWatchChecked,
  mailWatchDue,
  type MailWatchDue,
  markAppsNeedReauth,
  mySummarySettings,
  schema,
  type Tx,
  withSystem,
  withUser,
} from "@rift/db";
import { type AlertMailBatch, MAIL_ALERT_TOOL, type UnscopedApp } from "@rift/tools";
import { desc, eq, isNotNull } from "drizzle-orm";
import type { BoxTurnOutcome } from "./box-client.js";
import { alertMessage, mailAlertPrompt } from "./mail-alert-text.js";
import { localHhMm } from "./local-time.js";
import { callBox, cfg, markPlanSignedOut, type OpenedTurn } from "./turn.js";
import { runJob } from "./week-sweep.js";

/**
 * Mail alerts (ADR-0034). Every minute the sweep takes people due a mail check (every
 * `MAIL_CHECK_MINUTES`), and each gets a run: the toolhost finds their new mail (job
 * `mail_alerts`, no model), and only if it is worth waking the box for, the model reads it on the
 * person's own plan with one tool, `mail_alert`, which files a task from typed slots. Then code
 * (never the model) writes one message per person the tasks are for, from a fixed template, to
 * people who have messaged Otie, after their quiet hours.
 */
export const MAIL_CHECK_MINUTES = 5;
export { alertMessage, mailAlertPrompt };
const BATCH = 20;

/** The run's own folder: a stable UUID from the person's id (ADR-0026's helper takes UUIDs only). */
export function mailAlertFolderId(userId: string): string {
  const h = createHash("sha256").update(`otie:mail-alerts:${userId}`).digest("hex");
  const variant = ((parseInt(h.slice(16, 17), 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export interface Prepared {
  turnId: string;
  conversationId: string;
  provider: "claude" | "codex";
  name: string;
  timeZone: string;
}

/** Who and on which plan. Null: nothing to do (no chat with Otie, no own plan). */
export async function prepareMailAlerts(userId: string): Promise<Prepared | null> {
  const { db, devProvider } = cfg();
  return withUser(db, userId, async (tx) => {
    const [conversation] = await tx
      .select({ id: schema.conversations.id })
      .from(schema.conversations)
      .where(isNotNull(schema.conversations.userId))
      .orderBy(desc(schema.conversations.lastMessageAt))
      .limit(1);
    if (!conversation) return null;
    // Their own plan only (ADR-0005): a plan shared to them would show their mail to its owner.
    const provider = (await choosePlanProvider(tx, userId, { ownOnly: true })) ?? devProvider;
    if (!provider) return null;
    const [user] = await tx
      .select({ name: schema.users.displayName, timeZone: schema.users.timeZone })
      .from(schema.users)
      .where(eq(schema.users.id, userId));
    return {
      turnId: uuidv7(),
      conversationId: conversation.id,
      provider,
      name: (user?.name ?? "the person").split(/\s+/)[0] ?? "the person",
      timeZone: user?.timeZone ?? "Asia/Singapore",
    };
  });
}

export type AlertOutcome = BoxTurnOutcome & { mails: number; waiting: number };

/**
 * One step: find the new mail, then (if any is worth it) record the turn and run the model on it.
 * Returns no content.
 */
export async function readAndAlert(
  user: Pick<MailWatchDue, "userId" | "startedAt" | "boxAwake">,
  p: Prepared,
): Promise<AlertOutcome> {
  const batch = (await runJob({
    job: "mail_alerts",
    userId: user.userId,
    turnId: p.turnId,
    startedAt: user.startedAt.toISOString(),
    boxAwake: user.boxAwake,
  })) as AlertMailBatch;
  // A failure here leaves the row `ok` for the next run to find, and this run's mail still goes.
  if (batch?.reconnect?.length)
    await withUser(cfg().db, user.userId, (tx) =>
      unscopedInBackground(tx, user.userId, p.conversationId, batch.reconnect ?? []),
    ).catch(() => 0);
  const waiting = batch?.waiting ?? 0;
  if (!batch?.mails?.length)
    return { status: "success", toolCalls: [], timings: {}, mails: 0, waiting };
  await withUser(cfg().db, user.userId, (tx) =>
    tx.insert(schema.turns).values({
      id: p.turnId,
      userId: user.userId,
      conversationId: p.conversationId,
      provider: p.provider,
      status: "dispatched",
    }),
  );
  const turn: OpenedTurn = {
    run: { kind: "mail_alerts" },
    turnId: p.turnId,
    conversationId: p.conversationId,
    scope: { kind: "private" },
    scopeKey: "mail-alerts",
    provider: p.provider,
    resumeId: null,
    prompt: mailAlertPrompt(batch, { name: p.name, timeZone: p.timeZone, now: new Date() }),
    tainted: true,
    box: { work: "long_job" },
    allowedTools: [`mcp__rift__${MAIL_ALERT_TOOL}`],
    ownPlanOnly: true,
    folder: join("members", mailAlertFolderId(user.userId)),
  };
  const outcome = await callBox(user.userId, turn);
  return { ...outcome, mails: batch.mails.length, waiting };
}

export async function finishMailAlertRun(
  userId: string,
  p: Prepared,
  outcome: AlertOutcome,
): Promise<void> {
  if (outcome.mails === 0) return;
  const ok = outcome.status === "success";
  await withUser(cfg().db, userId, async (tx) => {
    await finishMailAlerts(tx, p.turnId, ok);
    await tx
      .update(schema.turns)
      .set({
        status: ok ? "completed" : outcome.status === "interrupted" ? "interrupted" : "failed",
        outcome: { ...outcome },
      })
      .where(eq(schema.turns.id, p.turnId));
    if (outcome.errorCode === "auth_required")
      await signedOutInBackground(tx, userId, p.provider, p.conversationId);
  });
}

/** What a background run says when it finds the person's own plan signed out: nobody asked anything. */
const SIGNED_OUT_PAUSED =
  "I've been signed out of your AI account, so I've paused the background work that runs on it, like checking your mail.";

/**
 * A background run (mail alerts, school mail, a routine since OT-053) found the person's own plan signed out (OT-052):
 * mark it, so the next check stops before waking the box, and tell them once in their own chat.
 * It points to Settings on the portal ("Sign in again"), never a signed reconnect link: that lasts
 * 30 minutes, and this message can wait longer (quiet hours, a WhatsApp outage), while "message me
 * for a link" fails when a plan shared with them still answers (review bot on #54). Only the run
 * that moved the plan from
 * connected queues the message, keyed by the plan's sign-in so it can't repeat for that sign-out.
 * Call inside `withUser`, after a run failed `auth_required` (the callers check).
 */
export async function signedOutInBackground(
  tx: Tx,
  userId: string,
  provider: "claude" | "codex",
  conversationId: string,
  now = new Date(),
): Promise<boolean> {
  const plan = await markPlanSignedOut(tx, userId, provider);
  if (!plan) return false;
  const after = await noticeAfter(tx, userId, now);
  const portal = cfg().reconnect?.baseUrl.replace(/\/$/, "");
  const text = portal
    ? `${SIGNED_OUT_PAUSED} Sign in to it again in Otie's settings, it takes a minute: ${portal}/settings`
    : `${SIGNED_OUT_PAUSED} Sign in to it again in Otie's settings.`;
  await tx
    .insert(schema.outboxMessages)
    .values({
      id: uuidv7(),
      userId,
      conversationId,
      idempotencyKey: `plan-signed-out:${plan.id}:${plan.signedInAt?.toISOString() ?? "never"}`,
      payload: { text },
      proactive: true,
      ...(after ? { deliverAfter: after } : {}),
    })
    .onConflictDoNothing({ target: schema.outboxMessages.idempotencyKey });
  return true;
}

/** When a background notice to this person may go: null for now, else when quiet hours end. */
async function noticeAfter(tx: Tx, userId: string, now: Date): Promise<Date | null> {
  const [user] = await tx
    .select({ timeZone: schema.users.timeZone })
    .from(schema.users)
    .where(eq(schema.users.id, userId));
  const quiet = await mySummarySettings(tx, userId);
  return quietUntil(
    now,
    user?.timeZone ?? "Asia/Singapore",
    quiet?.quietStart ?? null,
    quiet?.quietEnd ?? null,
  );
}

/** Catalog app ids for chat connect links, by Composio toolkit (those with required scopes). */
const CONNECT_APP: Readonly<Record<string, string>> = {
  gmail: "gmail",
  googlecalendar: "google-calendar",
};

/**
 * The mail alert run found a mailbox connected without the permission to read it (OT-061). In
 * one transaction, mark it `needs_reauth`, so no run reads it again (and, with no other mailbox,
 * the person is no longer due a check), and tell them once, in their own chat, keyed by the
 * connection: if anything fails, the row stays `ok` and the next run finds it again. Sent now, it
 * carries a one-tap reconnect link (30 minutes; the expired page says to ask Otie for a new one),
 * signed `another` so it always goes to Google's screen rather than adopting a working Gmail they
 * also have (review bot on #82). Held for quiet hours, a link would be dead on arrival, so it says
 * to ask for one instead. Call inside `withUser`; returns how many it marked.
 */
export async function unscopedInBackground(
  tx: Tx,
  userId: string,
  conversationId: string,
  unscoped: readonly UnscopedApp[],
  now = new Date(),
): Promise<number> {
  const marked = await markAppsNeedReauth(
    tx,
    unscoped.map((a) => a.id),
  );
  if (marked.length === 0) return 0;
  const after = await noticeAfter(tx, userId, now);
  const r = cfg().reconnect;
  for (const a of marked) {
    const name = APP_TOOLKITS[a.toolkit]?.name ?? "mail";
    const app = CONNECT_APP[a.toolkit];
    const link =
      !after && r && app
        ? connectLinkUrl(
            r.baseUrl,
            r.key,
            { userId, app, conversationId, another: true },
            now.getTime(),
          )
        : null;
    const lead = `Your ${name} connected without the permission I need, so I can't check it for new mail.`;
    const text = link
      ? `${lead} Reconnect it here and leave every box ticked on Google's screen: ${link} (the link works for 30 minutes; after that, ask me for a new one).`
      : `${lead} Ask me for a link to reconnect it when you're ready, and leave every box ticked on Google's screen.`;
    await tx
      .insert(schema.outboxMessages)
      .values({
        id: uuidv7(),
        userId,
        conversationId,
        idempotencyKey: `app-unscoped:${a.id}`,
        payload: { text },
        proactive: true,
        ...(after ? { deliverAfter: after } : {}),
      })
      .onConflictDoNothing({ target: schema.outboxMessages.idempotencyKey });
  }
  return marked.length;
}

/** When the recipient's quiet hours end (null: not in them now). */
export function quietUntil(
  now: Date,
  timeZone: string,
  start: string | null,
  end: string | null,
): Date | null {
  if (!inQuietHours(localHhMm(now, timeZone), start, end)) return null;
  for (let m = 1; m <= 24 * 60; m += 1) {
    const at = new Date(now.getTime() + m * 60_000);
    if (!inQuietHours(localHhMm(at, timeZone), start, end)) return at;
  }
  return null;
}

/** Queues each recipient's message for a run's new tasks, then marks them notified. */
export async function deliverMailAlerts(turnId: string, now = new Date()): Promise<number> {
  const { db } = cfg();
  const rows = await withSystem(db, (tx) => mailAlertsOutbox(tx, turnId));
  const byRecipient = new Map<string, MailAlertMessage[]>();
  for (const r of rows)
    byRecipient.set(r.recipientId, [...(byRecipient.get(r.recipientId) ?? []), r]);
  let sent = 0;
  for (const [recipient, mine] of byRecipient) {
    const first = mine[0];
    if (!first) continue;
    const after = quietUntil(now, first.timeZone, first.quietStart, first.quietEnd);
    const queued = await withUser(db, recipient, async (tx) => {
      const [conversation] = await tx
        .select({ id: schema.conversations.id })
        .from(schema.conversations)
        .where(isNotNull(schema.conversations.userId))
        .orderBy(desc(schema.conversations.lastMessageAt))
        .limit(1);
      if (!conversation) return false; // reply-first: never someone who hasn't messaged Otie
      await tx
        .insert(schema.outboxMessages)
        .values({
          id: uuidv7(),
          userId: recipient,
          conversationId: conversation.id,
          idempotencyKey: `mail-alert:${turnId}:${recipient}`,
          payload: { text: alertMessage(mine, now) },
          proactive: true,
          ...(after ? { deliverAfter: after } : {}),
        })
        .onConflictDoNothing({ target: schema.outboxMessages.idempotencyKey });
      return true;
    });
    if (queued) sent += 1;
  }
  await withSystem(db, (tx) =>
    mailAlertsNotified(
      tx,
      rows.map((r) => r.taskId),
    ),
  );
  return sent;
}

/** In the person's quiet hours with the box asleep, nothing is checked until they end. */
export function skipCheck(d: MailWatchDue, now: Date): boolean {
  return !d.boxAwake && inQuietHours(localHhMm(now, d.timeZone), d.quietStart, d.quietEnd);
}

async function mailAlertRunImpl(d: MailWatchDue): Promise<void> {
  const user = { ...d, startedAt: new Date(d.startedAt) };
  const { db } = cfg();
  try {
    if (skipCheck(user, new Date())) return;
    const p = await DBOS.runStep(() => prepareMailAlerts(user.userId), { name: "prepare" });
    if (!p) return;
    const outcome = await DBOS.runStep(
      () =>
        readAndAlert(user, p).catch((): AlertOutcome => ({
          status: "error",
          errorCode: "read_failed",
          toolCalls: [],
          timings: {},
          mails: 0,
          waiting: 0,
        })),
      { name: "readAndAlert" },
    );
    await DBOS.runStep(() => finishMailAlertRun(user.userId, p, outcome), { name: "finish" });
    if (outcome.mails > 0)
      await DBOS.runStep(() => deliverMailAlerts(p.turnId), { name: "deliver" });
  } finally {
    await DBOS.runStep(() => withSystem(db, (tx) => mailWatchChecked(tx, user.userId)), {
      name: "checked",
    });
  }
}

export const mailAlertRun = DBOS.registerWorkflow(mailAlertRunImpl, { name: "mailAlertRun" });

async function mailAlertSweepImpl(scheduledAt: Date): Promise<void> {
  const { db } = cfg();
  const due = await DBOS.runStep(
    () => withSystem(db, (tx) => mailWatchDue(tx, BATCH, MAIL_CHECK_MINUTES)),
    { name: "mailWatchDue" },
  );
  for (const d of due)
    await DBOS.startWorkflow(mailAlertRun, {
      workflowID: `mail-alerts:${d.userId}:${scheduledAt.toISOString()}`,
    })(d);
}

export const mailAlertSweep = DBOS.registerWorkflow(mailAlertSweepImpl, {
  name: "mailAlertSweep",
});
