import type { SchoolEntry } from "@rift/core";
import { sql } from "drizzle-orm";
import type { Tx } from "./dal.js";

/**
 * The family Vault and agent-browser tasks (ADR-0017, ADR-0018 as built): typed wrappers over the
 * `app_private` functions of migration 0070. "Current user" functions run inside `withUser`; the
 * rest are system paths (`withSystem`) of the vault service and the worker. Nothing here returns
 * a secret: `vaultFill` returns an envelope only the vault service's key opens.
 */

export type VaultPlatform = "mims" | "parents_gateway" | "other";
export type VaultUseBy = "parents" | "me";
export type BrowserTaskState =
  "queued" | "running" | "waiting_check" | "done" | "needs_check" | "failed";
export type VaultCheckKind = "singpass" | "code" | "captcha";

/** A refusal from a vault function (`not_allowed`, `token_used`, `bad_member`, `duplicate`, …). */
export class VaultError extends Error {
  constructor(readonly reason: string) {
    super(`vault: ${reason}`);
    this.name = "VaultError";
  }
}

async function vault<T>(run: Promise<T>): Promise<T> {
  try {
    return await run;
  } catch (error) {
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
    const m = cause instanceof Error ? /vault: (\w+)/.exec(cause.message) : null;
    if (m?.[1]) throw new VaultError(m[1]);
    throw error;
  }
}

const date = (v: unknown): Date | null =>
  v === null || v === undefined ? null : new Date(v as string | Date);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const rows = (r: { rows: Record<string, unknown>[] }) => r.rows;

export interface VaultItemRow {
  id: string;
  memberId: string;
  memberName: string;
  memberRole: "admin" | "co_admin" | "child" | "child_profile";
  platform: VaultPlatform;
  origin: string;
  label: string;
  usernameHint: string | null;
  hasSecret: boolean;
  useBy: VaultUseBy;
  mayDo: string[];
  needsCheck: boolean;
  openCheckId: string | null;
  addedByMe: boolean;
  lastUsedAt: Date | null;
  lastReadOkAt: Date | null;
  createdAt: Date;
  /**
   * The last sign-in check after saving: `checking`, `ok`, `needs_check`, or why it failed
   * (`login_failed`, `not_started`, …). Null when none ran.
   */
  verifyState: string | null;
  verifiedAt: Date | null;
  /**
   * First name of the parent a waiting login check was sent to; null when it was sent to the
   * viewer, or none waits. `openCheckId` is only for that parent and the one who saved the login
   * (ADR-0025), the same parents the check page opens for.
   */
  checkBy: string | null;
}

/** Current user (a parent): the logins they may see. */
export async function vaultItemsMine(tx: Tx): Promise<VaultItemRow[]> {
  const r = await vault(tx.execute(sql`select * from app_private.vault_items_mine()`));
  return rows(r).map((x) => ({
    id: x["id"] as string,
    memberId: x["member_id"] as string,
    memberName: x["member_name"] as string,
    memberRole: x["member_role"] as VaultItemRow["memberRole"],
    platform: x["platform"] as VaultPlatform,
    origin: x["origin"] as string,
    label: x["label"] as string,
    usernameHint: str(x["username_hint"]),
    hasSecret: x["has_secret"] === true,
    useBy: x["use_by"] as VaultUseBy,
    mayDo: (x["may_do"] as string[] | null) ?? [],
    needsCheck: x["check_state"] === "needs_check",
    openCheckId: str(x["open_check_id"]),
    addedByMe: x["added_by_me"] === true,
    lastUsedAt: date(x["last_used_at"]),
    lastReadOkAt: date(x["last_read_ok_at"]),
    createdAt: new Date(x["created_at"] as string),
    verifyState: str(x["verify_state"]),
    verifiedAt: date(x["verified_at"]),
    checkBy: str(x["check_by"]),
  }));
}

/**
 * Vault service, as the parent who just saved a login: one read to check it signs in (ADR-0025).
 * Null when skipped (paused, closed, no secret, or a read already under way).
 */
export async function vaultVerifyItem(
  tx: Tx,
  itemId: string,
  taskId: string,
): Promise<string | null> {
  const r = await vault(
    tx.execute(sql`select app_private.vault_verify_item(${itemId}, ${taskId}) as id`),
  );
  return str(rows(r)[0]?.["id"]);
}

/** Current user (a parent): whether the family's Vault is paused. */
export async function vaultStateMine(tx: Tx): Promise<{ pausedAt: Date | null }> {
  const r = await vault(tx.execute(sql`select * from app_private.vault_state_mine()`));
  return { pausedAt: date(rows(r)[0]?.["paused_at"]) };
}

/** Current user (a parent): "Pause all", or resume. */
export async function vaultSetPaused(tx: Tx, paused: boolean): Promise<void> {
  await vault(tx.execute(sql`select app_private.vault_set_paused(${paused})`));
}

/** Current user (the parent who added it): who may have Otie use a login. */
export async function vaultSetUseBy(tx: Tx, itemId: string, useBy: VaultUseBy): Promise<boolean> {
  const r = await vault(
    tx.execute(sql`select app_private.vault_set_use_by(${itemId}, ${useBy}) as ok`),
  );
  return rows(r)[0]?.["ok"] === true;
}

/** Current user (a parent who may use it): remove a login for good. */
export async function vaultRemoveItem(tx: Tx, itemId: string): Promise<boolean> {
  const r = await vault(tx.execute(sql`select app_private.vault_remove_item(${itemId}) as ok`));
  return rows(r)[0]?.["ok"] === true;
}

export interface VaultActivityRow {
  id: string;
  at: Date;
  action: "added" | "replaced" | "removed" | "paused" | "resumed" | "use_by_changed" | "used";
  result: "ok" | "started" | "failed" | "needs_check" | "refused";
  itemLabel: string | null;
  memberName: string | null;
  actorIsMe: boolean;
  actorName: string | null;
  /** The login the row is about (kept after it's removed); null for pause and resume. */
  itemId: string | null;
}

/** Current user (a parent): the activity log, newest first. */
export async function vaultActivityMine(tx: Tx, limit = 50): Promise<VaultActivityRow[]> {
  const r = await vault(tx.execute(sql`select * from app_private.vault_activity_mine(${limit})`));
  return rows(r).map((x) => ({
    id: x["id"] as string,
    at: new Date(x["at"] as string),
    action: x["action"] as VaultActivityRow["action"],
    result: x["result"] as VaultActivityRow["result"],
    itemLabel: str(x["item_label"]),
    memberName: str(x["member_name"]),
    actorIsMe: x["actor_is_me"] === true,
    actorName: str(x["actor_name"]),
    itemId: str(x["item_id"]),
  }));
}

export interface VaultCheckRow {
  id: string;
  kind: VaultCheckKind;
  state: "waiting" | "done" | "expired";
  origin: string;
  label: string;
  platform: VaultPlatform;
  memberName: string;
  taskState: BrowserTaskState;
  createdAt: Date;
  expiresAt: Date;
  doneAt: Date | null;
  /** The browser task waiting on it (the vault service relays a typed code to that task only). */
  taskId: string;
}

/** Current user: a login check they must do (/vault/check/:id), or null. */
export async function vaultCheckView(tx: Tx, checkId: string): Promise<VaultCheckRow | null> {
  const r = await vault(tx.execute(sql`select * from app_private.vault_check_view(${checkId})`));
  const x = rows(r)[0];
  if (!x) return null;
  return {
    id: x["id"] as string,
    kind: x["kind"] as VaultCheckKind,
    state: x["state"] as VaultCheckRow["state"],
    origin: x["origin"] as string,
    label: x["label"] as string,
    platform: x["platform"] as VaultPlatform,
    memberName: x["member_name"] as string,
    taskState: x["task_state"] as BrowserTaskState,
    createdAt: new Date(x["created_at"] as string),
    expiresAt: new Date(x["expires_at"] as string),
    doneAt: date(x["done_at"]),
    taskId: x["task_id"] as string,
  };
}

export interface SchoolPortalState {
  itemId: string;
  platform: VaultPlatform;
  label: string;
  needsCheck: boolean;
  lastReadOkAt: Date | null;
  /** The waiting login check's id, only for the parent who must do it. */
  openCheckId: string | null;
  /** First name of whoever has the waiting check's link; parents only (null for a child). */
  checkBy: string | null;
}

/** Current user (a parent, or the child): the portal logins behind a child's School page. */
export async function schoolPortalState(
  tx: Tx,
  childMemberId: string,
): Promise<SchoolPortalState[]> {
  const r = await tx.execute(sql`select * from app_private.school_portal_state(${childMemberId})`);
  return rows(r).map((x) => ({
    itemId: x["item_id"] as string,
    platform: x["platform"] as VaultPlatform,
    label: x["label"] as string,
    needsCheck: x["check_state"] === "needs_check",
    lastReadOkAt: date(x["last_read_ok_at"]),
    openCheckId: str(x["open_check_id"]),
    checkBy: str(x["check_by"]) || null,
  }));
}

export interface SchoolPortalItem {
  id: string;
  kind: "assignment" | "test" | "grade";
  title: string;
  subject: string | null;
  dueAt: Date | null;
  status: "due" | "late" | "done" | null;
  grade: string | null;
  sourceLabel: string;
  seenAt: Date;
}

/** Current user (a parent, or the child): the last items read from the child's portals. */
export async function schoolPortalItemsFor(
  tx: Tx,
  childMemberId: string,
): Promise<SchoolPortalItem[]> {
  const r = await tx.execute(
    sql`select * from app_private.school_portal_items_for(${childMemberId})`,
  );
  return rows(r).map((x) => ({
    id: x["id"] as string,
    kind: x["kind"] as SchoolPortalItem["kind"],
    title: x["title"] as string,
    subject: str(x["subject"]),
    dueAt: date(x["due_at"]),
    status: (x["status"] as SchoolPortalItem["status"]) ?? null,
    grade: str(x["grade"]),
    sourceLabel: x["source_label"] as string,
    seenAt: new Date(x["seen_at"] as string),
  }));
}

export interface StoreVaultItem {
  id: string;
  nonce: string;
  householdId: string;
  memberId: string;
  platform: VaultPlatform;
  origin: string;
  label: string;
  usernameHint: string | null;
  /** Made by the vault service; null only for Parents Gateway (Singpass on the phone). */
  envelope: string | null;
  useBy: VaultUseBy;
}

/** Vault service, as the parent of its form token: store or replace a login. */
export async function vaultStoreItem(tx: Tx, i: StoreVaultItem): Promise<"added" | "replaced"> {
  const r = await vault(
    tx.execute(sql`select app_private.vault_store_item(
      ${i.id}, ${i.nonce}, ${i.householdId}, ${i.memberId}, ${i.platform}, ${i.origin},
      ${i.label}, ${i.usernameHint}, ${i.envelope}, ${i.useBy}) as outcome`),
  );
  return rows(r)[0]?.["outcome"] as "added" | "replaced";
}

export type VaultFill =
  | { ok: true; householdId: string; envelope: string }
  | { ok: false; refusal: "task" | "origin" | "paused" | "not_allowed" | "no_secret" };

/** Vault service (system), for a runner's task token: the login's envelope, or why not. */
export async function vaultFill(
  tx: Tx,
  input: { taskId: string; itemId: string; origin: string },
): Promise<VaultFill> {
  const r = await tx.execute(
    sql`select * from app_private.vault_fill(${input.taskId}, ${input.itemId}, ${input.origin})`,
  );
  const x = rows(r)[0];
  const envelope = str(x?.["envelope"]);
  const householdId = str(x?.["household_id"]);
  if (envelope && householdId) return { ok: true, householdId, envelope };
  return { ok: false, refusal: (str(x?.["refusal"]) ?? "task") as never };
}

/** Current user (a parent): the logins as the model may know them (names only). */
export async function vaultLoginsForModel(tx: Tx): Promise<
  Array<{
    memberName: string;
    platform: VaultPlatform;
    label: string;
    needsCheck: boolean;
    lastReadOkAt: Date | null;
  }>
> {
  const r = await vault(tx.execute(sql`select * from app_private.vault_logins_for_model()`));
  return rows(r).map((x) => ({
    memberName: x["member_name"] as string,
    platform: x["platform"] as VaultPlatform,
    label: x["label"] as string,
    needsCheck: x["check_state"] === "needs_check",
    lastReadOkAt: date(x["last_read_ok_at"]),
  }));
}

export interface VaultReadTarget {
  itemId: string;
  memberId: string;
  memberName: string;
  origin: string;
  label: string;
  hasSecret: boolean;
}

/** Current user (a parent): the login a read would use, by member name and platform. */
export async function vaultReadTarget(
  tx: Tx,
  memberName: string,
  platform: VaultPlatform,
): Promise<VaultReadTarget[]> {
  const r = await vault(
    tx.execute(sql`select * from app_private.vault_read_target(${memberName}, ${platform})`),
  );
  return rows(r).map((x) => ({
    itemId: x["item_id"] as string,
    memberId: x["member_id"] as string,
    memberName: x["member_name"] as string,
    origin: x["origin"] as string,
    label: x["label"] as string,
    hasSecret: x["has_secret"] === true,
  }));
}

/** Current user (a parent), after the policy allowed `vault.use`: queue a read. */
export async function vaultRequestRead(tx: Tx, itemId: string, taskId: string): Promise<string> {
  const r = await vault(
    tx.execute(sql`select app_private.vault_request_read(${itemId}, ${taskId}) as id`),
  );
  return rows(r)[0]?.["id"] as string;
}

/** Current user: a task they asked for. */
export async function browserTaskView(
  tx: Tx,
  taskId: string,
): Promise<{
  state: BrowserTaskState;
  result: string | null;
  checkId: string | null;
  memberId: string;
  /** The login check's link went to this user's own chat (they asked and must do it). */
  checkToMe: boolean;
} | null> {
  const r = await tx.execute(sql`select * from app_private.browser_task_view(${taskId})`);
  const x = rows(r)[0];
  if (!x) return null;
  return {
    state: x["state"] as BrowserTaskState,
    result: str(x["result"]),
    checkId: str(x["check_id"]),
    memberId: x["member_id"] as string,
    checkToMe: x["check_to_me"] === true,
  };
}

/**
 * Worker (system), before finishing a read: whether the login was read before, the external ids
 * of its last snapshot (to mark what's new) and the asker's time zone.
 */
export async function browserTaskKnown(
  tx: Tx,
  taskId: string,
): Promise<{ readBefore: boolean; externalIds: string[]; timeZone: string } | null> {
  const r = await tx.execute(sql`select * from app_private.browser_task_known(${taskId})`);
  const x = rows(r)[0];
  if (!x) return null;
  return {
    readBefore: x["read_before"] === true,
    externalIds: (x["external_ids"] as string[] | null) ?? [],
    timeZone: (x["time_zone"] as string | null) ?? "Asia/Singapore",
  };
}

export interface ClaimedBrowserTask {
  taskId: string;
  householdId: string;
  itemId: string;
  platform: VaultPlatform;
  origin: string;
  label: string;
  memberId: string;
  memberName: string;
  requestedBy: string;
  /** `read`, or `verify`: the sign-in check right after a parent saved the login. */
  purpose: "read" | "verify";
}

/** Worker (system): claim queued tasks with a lease. */
export async function claimBrowserTasks(
  tx: Tx,
  limit: number,
  leaseSeconds: number,
): Promise<ClaimedBrowserTask[]> {
  const r = await tx.execute(
    sql`select * from app_private.browser_claim_tasks(${limit}, make_interval(secs => ${leaseSeconds}))`,
  );
  return rows(r).map((x) => ({
    taskId: x["task_id"] as string,
    householdId: x["household_id"] as string,
    itemId: x["item_id"] as string,
    platform: x["platform"] as VaultPlatform,
    origin: x["origin"] as string,
    label: x["label"] as string,
    memberId: x["member_id"] as string,
    memberName: x["member_name"] as string,
    requestedBy: x["requested_by"] as string,
    purpose: x["purpose"] === "verify" ? "verify" : "read",
  }));
}

/** Worker (system): extend a live task's lease (and record its VM). False once it is over. */
export async function leaseBrowserTask(
  tx: Tx,
  taskId: string,
  leaseSeconds: number,
  boxRef: string | null = null,
): Promise<boolean> {
  const r = await tx.execute(
    sql`select app_private.browser_task_lease(${taskId}, make_interval(secs => ${leaseSeconds}), ${boxRef}) as ok`,
  );
  return rows(r)[0]?.["ok"] === true;
}

/** An outbox message the worker rendered by code (never by a model). */
export interface RenderedMessage {
  outboxId: string;
  /**
   * `untrusted`: built from outside content (a portal read's checked items). Stored on the sent
   * message, so later turns see it fenced and tainted (migration 0085).
   */
  payload: { text: string; untrusted?: "school portal" };
}

/** Worker (system), Flow E1: open a login check and message the parent who saved the login. */
export async function openBrowserCheck(
  tx: Tx,
  input: {
    taskId: string;
    checkId: string;
    kind: VaultCheckKind;
    ttlSeconds: number;
    message: RenderedMessage;
  },
): Promise<string | null> {
  const r = await tx.execute(sql`select app_private.browser_task_open_check(
    ${input.taskId}, ${input.checkId}, ${input.kind}, make_interval(secs => ${input.ttlSeconds}),
    ${input.message.outboxId}, ${JSON.stringify(input.message.payload)}::jsonb) as id`);
  return str(rows(r)[0]?.["id"]);
}

/** Worker (system): the portal moved on after the check. */
export async function browserCheckPassed(tx: Tx, taskId: string): Promise<boolean> {
  const r = await tx.execute(sql`select app_private.browser_task_check_passed(${taskId}) as ok`);
  return rows(r)[0]?.["ok"] === true;
}

/** One item read from a portal, as the worker stores it. */
export interface PortalReadItem {
  kind: "assignment" | "test" | "grade";
  title: string;
  subject: string | null;
  dueAt: string | null;
  status: "due" | "late" | "done" | null;
  grade: string | null;
  sourceLabel: string;
  externalId: string;
}

/** Worker (system): a task ended; store the read and tell the person who asked. */
export async function finishBrowserTask(
  tx: Tx,
  input: {
    taskId: string;
    state: "done" | "needs_check" | "failed";
    result: string;
    items: readonly PortalReadItem[];
    message: RenderedMessage | null;
  },
): Promise<boolean> {
  const items = input.items.map((i) => ({
    kind: i.kind,
    title: i.title,
    subject: i.subject,
    due_at: i.dueAt,
    status: i.status,
    grade: i.grade,
    source_label: i.sourceLabel,
    external_id: i.externalId,
  }));
  const r = await tx.execute(sql`select app_private.browser_task_finish(
    ${input.taskId}, ${input.state}, ${input.result}, ${JSON.stringify(items)}::jsonb,
    ${input.message?.outboxId ?? null},
    ${input.message ? JSON.stringify(input.message.payload) : null}::jsonb) as ok`);
  return rows(r)[0]?.["ok"] === true;
}

/** Worker (system): browser VMs left behind by ended or lost tasks. */
export async function lostBrowserTasks(
  tx: Tx,
  limit: number,
): Promise<Array<{ taskId: string; boxRef: string }>> {
  const r = await tx.execute(sql`select * from app_private.browser_tasks_lost(${limit})`);
  return rows(r).map((x) => ({ taskId: x["task_id"] as string, boxRef: x["box_ref"] as string }));
}

/** Worker (system): the task's browser VM is destroyed. */
export async function browserTaskBoxGone(tx: Tx, taskId: string): Promise<void> {
  await tx.execute(sql`select app_private.browser_task_box_gone(${taskId})`);
}

/**
 * A child's portal reads as School page entries (ADR-0025): merged at read time with calendar,
 * mail and chat items, never written into `school_items`. Items from a login that needs a login
 * check are the last good read, so they are marked stale. Parents, and the child for their own.
 */
export async function schoolPortalEntries(
  tx: Tx,
  childMemberId: string,
): Promise<{ entries: SchoolEntry[]; portals: SchoolPortalState[] }> {
  const portals = await schoolPortalState(tx, childMemberId);
  const items = await schoolPortalItemsFor(tx, childMemberId);
  const needsCheck = portals.some((p) => p.needsCheck);
  return {
    portals,
    entries: items.map((i) => ({
      id: i.id,
      childMemberId,
      kind: i.kind,
      title: i.title,
      subject: i.subject,
      dueAt: i.dueAt,
      allDay: false,
      status: i.status,
      grade: i.grade,
      signIn: null,
      sourceKind: "portal",
      sourceLabel: i.sourceLabel,
      sourceLink: null,
      seenAt: i.seenAt,
      stale: needsCheck,
    })),
  };
}

/** Worker (system): a browser VM started for a family's reads (counted in `box_fleet_usage`). */
export async function browserVmStarted(
  tx: Tx,
  householdId: string,
  reads: number,
): Promise<string> {
  const r = await tx.execute(
    sql`select app_private.browser_vm_started(${householdId}, ${reads}) as id`,
  );
  return rows(r)[0]?.["id"] as string;
}

/** Worker (system): that VM is destroyed. */
export async function browserVmStopped(tx: Tx, id: string): Promise<void> {
  await tx.execute(sql`select app_private.browser_vm_stopped(${id})`);
}
