import { sql } from "drizzle-orm";
import type { Tx } from "./dal.js";
import type { TaskArea } from "./schema/mail-alerts.js";

/**
 * Mail alerts and family tasks (ADR-0034): typed wrappers over the `app_private` functions.
 * "Current user" ones run inside `withUser` and check who may see or change what themselves; the
 * rest are system entry points for the worker.
 */

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const uuids = (ids: readonly string[]) => sql`${`{${ids.join(",")}}`}::uuid[]`;
const day = (v: unknown): string | null =>
  v instanceof Date ? v.toISOString().slice(0, 10) : str(v);

export interface MailWatchDue {
  userId: string;
  householdId: string;
  timeZone: string;
  quietStart: string | null;
  quietEnd: string | null;
  /** The family's box is running: a model run now costs no start. */
  boxAwake: boolean;
  /** Mail received before this is never alerted. */
  startedAt: Date;
}

/** System (worker): people due a mail check, claimed for 10 minutes. */
export async function mailWatchDue(
  tx: Tx,
  limit: number,
  everyMinutes: number,
): Promise<MailWatchDue[]> {
  const r = await tx.execute(
    sql`select * from app_private.mail_watch_due(${limit}, make_interval(mins => ${everyMinutes}))`,
  );
  return r.rows.map((row) => ({
    userId: row["user_id"] as string,
    householdId: row["household_id"] as string,
    timeZone: row["time_zone"] as string,
    quietStart: str(row["quiet_start"]),
    quietEnd: str(row["quiet_end"]),
    boxAwake: row["box_awake"] === true,
    startedAt: new Date(row["started_at"] as string),
  }));
}

/** System (worker): this person's check is over; the next is due after the interval. */
export async function mailWatchChecked(tx: Tx, userId: string): Promise<void> {
  await tx.execute(sql`select app_private.mail_watch_checked(${userId}::uuid)`);
}

/** Current user: whether their mail alerts are on. */
export async function mailAlertsOn(tx: Tx): Promise<boolean> {
  const r = await tx.execute(sql`select app_private.mail_alerts_on() as on`);
  return r.rows[0]?.["on"] !== false;
}

/** Current user: turn their mail alerts on or off. False: they aren't in a family. */
export async function setMailAlerts(tx: Tx, on: boolean): Promise<boolean> {
  const r = await tx.execute(sql`select app_private.mail_alerts_set(${on}) as ok`);
  return r.rows[0]?.["ok"] === true;
}

export interface MailAlertCandidate {
  toolkit: "gmail" | "outlook";
  /** The mailbox's label as read: its address, or a stand-in until that is known. */
  account: string;
  /** The connection read (`connected_accounts.id`, the caller's own). */
  connectionId?: string | null;
  messageId: string;
  /** The mailbox is shared with the family as items. */
  shared: boolean;
  link: string | null;
  receivedAt: Date | null;
}

/**
 * Current user: which candidate emails this run reads (`take`), with their refs, or would read
 * (not `take`: nothing is written and `ref` is null).
 */
export async function noteMailAlerts(
  tx: Tx,
  turnId: string,
  mails: readonly MailAlertCandidate[],
  max: number,
  take: boolean,
): Promise<Array<{ ref: string | null; toolkit: string; account: string; messageId: string }>> {
  const json = JSON.stringify(
    mails.map((m) => ({
      toolkit: m.toolkit,
      account: m.account,
      connection: m.connectionId ?? null,
      message_id: m.messageId,
      shared: m.shared,
      link: m.link,
      received_at: m.receivedAt?.toISOString() ?? null,
    })),
  );
  const r = await tx.execute(
    sql`select * from app_private.mail_alert_note(${turnId}::uuid, ${json}::jsonb, ${max}, ${take})`,
  );
  return r.rows.map((row) => ({
    ref: str(row["ref"]),
    toolkit: row["toolkit"] as string,
    account: row["account"] as string,
    messageId: row["message_id"] as string,
  }));
}

export interface MailAlertSlots {
  area: TaskArea;
  title: string;
  /** YYYY-MM-DD. */
  due?: string | null;
  amount?: number | null;
  currency?: string | null;
}

export type MailAlertFiled =
  | { outcome: "filed"; taskId: string; assigneeId: string; private: boolean }
  | { outcome: "no_mail" | "exists" | "limit" };

/** Current user: file the alert for the email behind `ref` in run `turnId`. */
export async function fileMailAlert(
  tx: Tx,
  turnId: string,
  ref: string,
  slots: MailAlertSlots,
): Promise<MailAlertFiled> {
  const r = await tx.execute(
    sql`select * from app_private.mail_alert_file(${turnId}::uuid, ${ref}, ${slots.area}, ${slots.title}, ${slots.due ?? null}::date, ${slots.amount ?? null}::numeric, ${slots.currency ?? null})`,
  );
  const row = r.rows[0] ?? {};
  const outcome = row["outcome"] as string;
  return outcome === "filed"
    ? {
        outcome,
        taskId: row["task_id"] as string,
        assigneeId: row["assignee"] as string,
        private: row["is_private"] === true,
      }
    : { outcome: outcome as "no_mail" | "exists" | "limit" };
}

/** Current user: the run is over (its emails read, or to be tried again). */
export async function finishMailAlerts(tx: Tx, turnId: string, ok: boolean): Promise<void> {
  await tx.execute(sql`select app_private.mail_alert_finish(${turnId}::uuid, ${ok})`);
}

export interface MailAlertMessage {
  taskId: string;
  ownerId: string;
  ownerName: string;
  recipientId: string;
  recipientName: string;
  assigneeId: string | null;
  assigneeName: string | null;
  timeZone: string;
  quietStart: string | null;
  quietEnd: string | null;
  private: boolean;
  area: TaskArea | null;
  title: string;
  dueOn: string | null;
  amount: string | null;
  currency: string | null;
  link: string | null;
}

/** System (worker): a run's tasks whose message isn't queued yet, with who gets each. */
export async function mailAlertsOutbox(tx: Tx, turnId: string): Promise<MailAlertMessage[]> {
  const r = await tx.execute(sql`select * from app_private.mail_alerts_outbox(${turnId}::uuid)`);
  return r.rows.map((row) => ({
    taskId: row["task_id"] as string,
    ownerId: row["owner_id"] as string,
    ownerName: str(row["owner_name"]) ?? "Someone",
    recipientId: row["recipient_id"] as string,
    recipientName: str(row["recipient_name"]) ?? "Someone",
    assigneeId: str(row["assignee_id"]),
    assigneeName: str(row["assignee_name"]),
    timeZone: str(row["time_zone"]) ?? "Asia/Singapore",
    quietStart: str(row["quiet_start"]),
    quietEnd: str(row["quiet_end"]),
    private: row["is_private"] === true,
    area: str(row["area"]) as TaskArea | null,
    title: row["title"] as string,
    dueOn: day(row["due_on"]),
    amount: row["amount"] == null ? null : String(row["amount"]),
    currency: str(row["currency"]),
    link: str(row["link"]),
  }));
}

/** System (worker): these tasks' messages are queued. */
export async function mailAlertsNotified(tx: Tx, taskIds: readonly string[]): Promise<void> {
  if (taskIds.length === 0) return;
  await tx.execute(sql`select app_private.mail_alerts_notified(${uuids(taskIds)})`);
}

export type DutyArea = Exclude<TaskArea, "work" | "other">;

/** Current user (a parent): who handles an area; null clears it. */
export async function setFamilyDuty(
  tx: Tx,
  area: DutyArea,
  userId: string | null,
): Promise<"ok" | "not_allowed" | "not_adult"> {
  const r = await tx.execute(
    sql`select app_private.family_duty_set(${area}, ${userId}::uuid) as r`,
  );
  return r.rows[0]?.["r"] as "ok" | "not_allowed" | "not_adult";
}

/** Current user: who handles what in their family. */
export async function familyDuties(
  tx: Tx,
): Promise<Array<{ area: DutyArea; userId: string; name: string }>> {
  const r = await tx.execute(sql`select * from app_private.family_duties_list()`);
  return r.rows.map((row) => ({
    area: row["area"] as DutyArea,
    userId: row["user_id"] as string,
    name: str(row["name"]) ?? "Someone",
  }));
}

export interface FamilyTask {
  id: string;
  title: string;
  area: TaskArea | null;
  dueOn: string | null;
  amount: string | null;
  currency: string | null;
  private: boolean;
  source: "chat" | "mail";
  assigneeId: string | null;
  assigneeName: string | null;
  addedByName: string | null;
  doneAt: Date | null;
}

/** Current user: add a task. Null: they aren't in a family, or the assignee isn't in it. */
export async function addFamilyTask(
  tx: Tx,
  task: {
    title: string;
    due?: string | null;
    assigneeId?: string | null;
    private?: boolean;
    area?: TaskArea | null;
  },
): Promise<string | null> {
  const r = await tx.execute(
    sql`select app_private.family_task_add(${task.title}, ${task.due ?? null}::date, ${task.assigneeId ?? null}::uuid, ${task.private ?? false}, ${task.area ?? null}) as id`,
  );
  return str(r.rows[0]?.["id"]);
}

/** Current user: the tasks they may see, open ones (and recently done ones with `done`). */
export async function familyTasks(tx: Tx, done = false): Promise<FamilyTask[]> {
  const r = await tx.execute(sql`select * from app_private.family_tasks_list(${done})`);
  return r.rows.map((row) => ({
    id: row["id"] as string,
    title: row["title"] as string,
    area: str(row["area"]) as TaskArea | null,
    dueOn: day(row["due_on"]),
    amount: row["amount"] == null ? null : String(row["amount"]),
    currency: str(row["currency"]),
    private: row["is_private"] === true,
    source: row["source"] as "chat" | "mail",
    assigneeId: str(row["assignee_id"]),
    assigneeName: str(row["assignee_name"]),
    addedByName: str(row["added_by_name"]),
    doneAt: row["done_at"] ? new Date(row["done_at"] as string) : null,
  }));
}

/** Current user: tick a task done (or open it again). False: they can't see it. */
export async function setFamilyTaskDone(tx: Tx, id: string, done: boolean): Promise<boolean> {
  const r = await tx.execute(sql`select app_private.family_task_done(${id}::uuid, ${done}) as ok`);
  return r.rows[0]?.["ok"] === true;
}

/** Flow E7: how many tasks were filed from mail read from this mailbox. */
export async function mailAlertItemCount(
  tx: Tx,
  account: string,
  connectionIds: readonly string[] = [],
): Promise<number> {
  const r = await tx.execute(
    sql`select app_private.mail_alert_account_item_count(${account}, ${uuids(connectionIds)}) as n`,
  );
  return Number(r.rows[0]?.["n"] ?? 0);
}

/** Flow E7: deletes the mail read from this mailbox and the tasks filed from it. */
export async function forgetMailAlerts(
  tx: Tx,
  account: string,
  connectionIds: readonly string[] = [],
): Promise<number> {
  const r = await tx.execute(
    sql`select app_private.mail_alert_forget_account(${account}, ${uuids(connectionIds)}) as n`,
  );
  return Number(r.rows[0]?.["n"] ?? 0);
}

/**
 * Current user: give a task to someone in the family (after their yes on a card), telling them in
 * their own chat with `text` when they have one.
 */
export async function assignFamilyTask(
  tx: Tx,
  id: string,
  userId: string,
  text: string | null,
): Promise<"told" | "assigned" | "not_allowed" | "gone"> {
  const r = await tx.execute(
    sql`select app_private.family_task_assign(${id}::uuid, ${userId}::uuid, ${text}) as r`,
  );
  return r.rows[0]?.["r"] as "told" | "assigned" | "not_allowed" | "gone";
}
