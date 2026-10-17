import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgPolicy,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { app, currentUserId, id, timestamps } from "./common.js";
import { users } from "./identity.js";

/**
 * Permission storage for ADR-0010. Values such as `capability` are checked against the
 * `@rift/policy` vocabulary in code; the database guarantees ownership, single use and expiry.
 */

export const grantKind = app.enum("grant_kind", [
  "once",
  "chat",
  "task",
  "recipient",
  "household",
  "domain",
  "site",
  "routine",
  "calendar",
  "time_window",
]);

export const grantVia = app.enum("grant_via", ["card", "chat", "portal", "routine"]);

/** A standing permission: capability + scope, checked again by the toolhost at execution. */
export const grants = app
  .table(
    "grants",
    {
      id: id(),
      userId: uuid("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      capability: text("capability").notNull(),
      kind: grantKind("kind").notNull(),
      /** Scope keys in plain data, e.g. `{ recipients: ["ms.tan@example.com"] }` or `{ site: "…" }`. */
      scope: jsonb("scope").notNull(),
      account: text("account"),
      contentBounds: jsonb("content_bounds"),
      actionHash: text("action_hash"),
      expiresAt: timestamp("expires_at", { withTimezone: true }),
      maxUses: integer("max_uses"),
      uses: integer("uses").notNull().default(0),
      lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
      createdVia: grantVia("created_via").notNull(),
      sourceApprovalId: uuid("source_approval_id"),
      revokedAt: timestamp("revoked_at", { withTimezone: true }),
      ...timestamps,
    },
    (t) => [
      check(
        "grants_once_is_exact",
        sql`${t.kind} <> 'once' or (${t.actionHash} is not null and ${t.maxUses} = 1)`,
      ),
      check(
        "grants_bounded",
        sql`${t.expiresAt} is not null or ${t.kind} in ('household', 'routine', 'calendar')`,
      ),
      check("grants_uses_within_max", sql`${t.maxUses} is null or ${t.uses} <= ${t.maxUses}`),
      index("grants_user_capability_idx").on(t.userId, t.capability),
      pgPolicy("grants_owner_read", { for: "select", using: sql`${t.userId} = ${currentUserId}` }),
      pgPolicy("grants_owner_insert", {
        for: "insert",
        withCheck: sql`${t.userId} = ${currentUserId}`,
      }),
      pgPolicy("grants_owner_update", {
        for: "update",
        using: sql`${t.userId} = ${currentUserId}`,
        withCheck: sql`${t.userId} = ${currentUserId}`,
      }),
    ],
  )
  .enableRLS();

export const approvalState = app.enum("approval_state", [
  "pending",
  "approved",
  "declined",
  "expired",
  "executed",
  "failed",
]);

/**
 * An approval card. A YES counts only for one open card, bound to the hash of the exact tool and
 * arguments, before expiry (ADR-0010 §4 "consent is decided by code").
 */
export const approvalRequests = app
  .table(
    "approval_requests",
    {
      id: id(),
      userId: uuid("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      capability: text("capability").notNull(),
      tool: text("tool").notNull(),
      actionHash: text("action_hash").notNull(),
      /** Exactly what will happen, as shown on the card (account, recipients, content). */
      preview: jsonb("preview").notNull(),
      /** Standing grants the card offers, in plain words. */
      offer: jsonb("offer").notNull().default([]),
      state: approvalState("state").notNull().default("pending"),
      turnId: uuid("turn_id"),
      runId: uuid("run_id"),
      expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
      decidedAt: timestamp("decided_at", { withTimezone: true }),
      decidedVia: grantVia("decided_via"),
      ...timestamps,
    },
    (t) => [
      index("approval_requests_user_state_idx").on(t.userId, t.state),
      pgPolicy("approval_requests_owner_read", {
        for: "select",
        using: sql`${t.userId} = ${currentUserId}`,
      }),
      pgPolicy("approval_requests_owner_insert", {
        for: "insert",
        withCheck: sql`${t.userId} = ${currentUserId} and ${t.state} = 'pending'`,
      }),
    ],
  )
  .enableRLS();

export const executionStatus = app.enum("execution_status", ["started", "succeeded", "failed"]);

/**
 * One action actually performed. The idempotency key (approval id, grant-use id, or the turn and
 * action hash of an automatic own-data write) is unique, so a retried step can never act twice
 * (ADR-0010 §4). Automatic writes are recorded only for tools that say what they did and how to
 * undo it, so Home can list them with Undo for 24 hours (ADR-0010 as built, 2026-10-18).
 */
export const actionExecutions = app
  .table(
    "action_executions",
    {
      id: id(),
      userId: uuid("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      idempotencyKey: text("idempotency_key").notNull(),
      approvalId: uuid("approval_id").references(() => approvalRequests.id),
      grantId: uuid("grant_id").references(() => grants.id),
      capability: text("capability").notNull(),
      tool: text("tool").notNull(),
      actionHash: text("action_hash").notNull(),
      status: executionStatus("status").notNull().default("started"),
      /** Delivery evidence (provider message id), never content. */
      evidence: jsonb("evidence"),
      /** Ran without a card or grant: an own-data write the policy allows (ADR-0010 §1 "auto"). */
      auto: boolean("auto").notNull().default(false),
      /** What was done, one line rendered by code from the arguments (shown on Home). */
      summary: text("summary"),
      /** The inverse call `{ tool, input }` that undoes it; null when there is no undo. */
      undo: jsonb("undo"),
      undoneAt: timestamp("undone_at", { withTimezone: true }),
      ...timestamps,
    },
    (t) => [
      uniqueIndex("action_executions_idempotency_uq").on(t.idempotencyKey),
      index("action_executions_user_created_idx").on(t.userId, t.createdAt),
      check(
        "action_executions_authorised",
        sql`${t.approvalId} is not null or ${t.grantId} is not null or ${t.auto}`,
      ),
      pgPolicy("action_executions_owner_read", {
        for: "select",
        using: sql`${t.userId} = ${currentUserId}`,
      }),
      pgPolicy("action_executions_owner_insert", {
        for: "insert",
        withCheck: sql`${t.userId} = ${currentUserId}`,
      }),
      pgPolicy("action_executions_owner_update", {
        for: "update",
        using: sql`${t.userId} = ${currentUserId}`,
        withCheck: sql`${t.userId} = ${currentUserId}`,
      }),
    ],
  )
  .enableRLS();
