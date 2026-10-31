import { sql } from "drizzle-orm";
import { check, index, integer, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { app, id } from "./common.js";
import { householdMembers, households, users } from "./identity.js";

/**
 * The family Vault (ADR-0017) and the agent browser's tasks (ADR-0018), as built for the Otie MVP
 * (school portal logins, Flow A step 8, Flow E1).
 *
 * Every table here is system-only: RLS forced, no policies, no table grants. The portal, the vault
 * service, the toolhost and the worker reach them only through `app_private` functions, which
 * check the family role on every call (only a parent manages logins; children never do, ADR-0021).
 *
 * Secrets are stored only as `@rift/crypto` envelopes made by the vault service with its own key
 * (`VAULT_KMS_KEY_ID`, dev: `VAULT_DEV_KEY`), bound to `{household_id, item_id}`. No other service
 * holds that key, so the database role every service shares can read the envelope but never the
 * secret. No table here holds a secret in clear: activity rows hold codes, never values.
 */

/** Platforms the Vault knows (MVP scope Part 7): MIMS (SLS, Classroom, Teams), Parents Gateway, other. */
const PLATFORMS = sql`('mims', 'parents_gateway', 'other')`;

export const vaultItems = app
  .table(
    "vault_items",
    {
      id: id(),
      householdId: uuid("household_id")
        .notNull()
        .references(() => households.id, { onDelete: "cascade" }),
      /** Whose account it is: a child (or child profile), or the parent's own. */
      memberId: uuid("member_id")
        .notNull()
        .references(() => householdMembers.id, { onDelete: "cascade" }),
      platform: text("platform").notNull(),
      /** The exact https origin the login is bound to; fills happen only on this origin. */
      origin: text("origin").notNull(),
      /** What the page shows ("MIMS", or the host of another portal). */
      label: text("label").notNull(),
      /** A masked hint of the username ("aa•••"), made by the vault service; never the username. */
      usernameHint: text("username_hint"),
      /** Username and password, encrypted by the vault service. Null when nothing is typed (Singpass). */
      secretEnvelope: text("secret_envelope"),
      addedBy: uuid("added_by").references(() => users.id, { onDelete: "set null" }),
      /** Who in the family may have Otie use it: both parents, or only the parent who added it. */
      useBy: text("use_by").notNull().default("parents"),
      /** What Otie may do with it. v1: read only (book and pay come later). */
      mayDo: text("may_do")
        .array()
        .notNull()
        .default(sql`'{read}'::text[]`),
      /** The portal is waiting for a login check (Singpass, a code, a CAPTCHA). */
      checkState: text("check_state"),
      lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
      lastReadOkAt: timestamp("last_read_ok_at", { withTimezone: true }),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
      updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
      uniqueIndex("vault_items_login_uq").on(t.memberId, t.platform, t.origin),
      index("vault_items_household_idx").on(t.householdId),
      check("vault_items_platform", sql`${t.platform} in ${PLATFORMS}`),
      check("vault_items_origin", sql`${t.origin} ~ '^https://[a-z0-9.-]+(:[0-9]+)?$'`),
      check("vault_items_label", sql`length(${t.label}) between 1 and 80`),
      check("vault_items_use_by", sql`${t.useBy} in ('parents', 'me')`),
      check("vault_items_may_do", sql`${t.mayDo} <@ '{read}'::text[]`),
      check(
        "vault_items_check_state",
        sql`${t.checkState} is null or ${t.checkState} = 'needs_check'`,
      ),
    ],
  )
  .enableRLS();

/** "Pause all": while set, every use of the family's Vault fails closed. */
export const vaultHouseholds = app
  .table("vault_households", {
    householdId: uuid("household_id")
      .primaryKey()
      .references(() => households.id, { onDelete: "cascade" }),
    pausedAt: timestamp("paused_at", { withTimezone: true }),
    pausedBy: uuid("paused_by").references(() => users.id, { onDelete: "set null" }),
  })
  .enableRLS();

/**
 * The Vault's activity log, shown to the parents: every add, change, removal, pause and use, with
 * the date and result. Codes only; never a value. Kept after an item is removed (`item_id` has no
 * foreign key; `item_label` is the label at the time).
 */
export const vaultActivity = app
  .table(
    "vault_activity",
    {
      id: id(),
      householdId: uuid("household_id")
        .notNull()
        .references(() => households.id, { onDelete: "cascade" }),
      itemId: uuid("item_id"),
      itemLabel: text("item_label"),
      memberId: uuid("member_id").references(() => householdMembers.id, { onDelete: "set null" }),
      actorUserId: uuid("actor_user_id").references(() => users.id, { onDelete: "set null" }),
      /** Set for a login only its adder may use: the other parent doesn't see its activity. */
      privateTo: uuid("private_to").references(() => users.id, { onDelete: "cascade" }),
      action: text("action").notNull(),
      result: text("result").notNull(),
      taskId: uuid("task_id"),
      at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
      index("vault_activity_household_idx").on(t.householdId, t.at),
      uniqueIndex("vault_activity_task_uq").on(t.taskId),
      check(
        "vault_activity_action",
        sql`${t.action} in ('added', 'replaced', 'removed', 'paused', 'resumed', 'use_by_changed', 'used')`,
      ),
      check(
        "vault_activity_result",
        sql`${t.result} in ('ok', 'started', 'failed', 'needs_check', 'refused')`,
      ),
    ],
  )
  .enableRLS();

/** Single-use form tokens: the nonce of each save the vault service accepted. */
export const vaultFormUses = app
  .table("vault_form_uses", {
    nonce: text("nonce").primaryKey(),
    usedAt: timestamp("used_at", { withTimezone: true }).notNull().defaultNow(),
  })
  .enableRLS();

/**
 * One agent-browser task (ADR-0018): read one portal with one saved login, in its own short-lived
 * browser VM. Queued by the toolhost after the policy allowed `vault.use`; run by the worker.
 */
export const browserTasks = app
  .table(
    "browser_tasks",
    {
      id: id(),
      householdId: uuid("household_id")
        .notNull()
        .references(() => households.id, { onDelete: "cascade" }),
      itemId: uuid("item_id")
        .notNull()
        .references(() => vaultItems.id, { onDelete: "cascade" }),
      requestedBy: uuid("requested_by")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      state: text("state").notNull().default("queued"),
      /**
       * `read` (asked for through the policy) or `verify`: the one sign-in check right after a
       * parent saves a login on the portal (ADR-0017 scope, ADR-0025).
       */
      purpose: text("purpose").notNull().default("read"),
      /** Why it ended: a short code (`ok`, `login_failed`, `check_timeout`, `paused`, `error`, …). */
      result: text("result"),
      /** The provider's id of the browser VM, for cleanup if the worker dies mid-task. */
      boxRef: text("box_ref"),
      leaseUntil: timestamp("lease_until", { withTimezone: true }),
      startedAt: timestamp("started_at", { withTimezone: true }),
      finishedAt: timestamp("finished_at", { withTimezone: true }),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
      updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
      index("browser_tasks_state_idx").on(t.state, t.createdAt),
      index("browser_tasks_item_idx").on(t.itemId),
      check("browser_tasks_purpose", sql`${t.purpose} in ('read', 'verify')`),
      check(
        "browser_tasks_state",
        sql`${t.state} in ('queued', 'running', 'waiting_check', 'done', 'needs_check', 'failed')`,
      ),
    ],
  )
  .enableRLS();

/**
 * Browser VMs whose task row was deleted while the VM was still recorded (a login, child profile
 * or family removed mid-read; a family closing, ADR-0021 as built). Kept by a trigger on
 * `browser_tasks` so the worker's lost-task sweep still destroys the VM if its runner is gone.
 * System-only like the rest.
 */
export const browserVmLeftovers = app
  .table("browser_vm_leftovers", {
    taskId: uuid("task_id").primaryKey(),
    boxRef: text("box_ref").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  })
  .enableRLS();

/**
 * One browser VM start (ADR-0025): a family's queued reads run together in one VM. Counted with
 * household box starts against the substrate's daily start limit, and its run time with the
 * fleet's compute (`box_fleet_usage`). System-only like the rest.
 */
export const browserVmStarts = app
  .table(
    "browser_vm_starts",
    {
      id: id(),
      householdId: uuid("household_id")
        .notNull()
        .references(() => households.id, { onDelete: "cascade" }),
      reads: integer("reads").notNull(),
      /** `read`: school portal reads (ADR-0025); `browse`: a browsing session (ADR-0033). */
      purpose: text("purpose").notNull().default("read"),
      startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
      stoppedAt: timestamp("stopped_at", { withTimezone: true }),
    },
    (t) => [
      index("browser_vm_starts_started_idx").on(t.startedAt),
      check("browser_vm_starts_purpose", sql`${t.purpose} in ('read', 'browse')`),
    ],
  )
  .enableRLS();

/**
 * A login check (Flow E1): the portal asks for Singpass, a code or a CAPTCHA. The parent it was
 * sent to (`user_id`: who saved the login, or who asked if the saver has no chat with Otie) and
 * the parent who saved it see it, at /vault/check/:id, and complete it on their phone.
 */
export const vaultChecks = app
  .table(
    "vault_checks",
    {
      id: id(),
      taskId: uuid("task_id")
        .notNull()
        .references(() => browserTasks.id, { onDelete: "cascade" }),
      itemId: uuid("item_id")
        .notNull()
        .references(() => vaultItems.id, { onDelete: "cascade" }),
      userId: uuid("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      kind: text("kind").notNull(),
      state: text("state").notNull().default("waiting"),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
      expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
      doneAt: timestamp("done_at", { withTimezone: true }),
    },
    (t) => [
      uniqueIndex("vault_checks_task_uq").on(t.taskId),
      check("vault_checks_kind", sql`${t.kind} in ('singpass', 'code', 'captcha')`),
      check("vault_checks_state", sql`${t.state} in ('waiting', 'done', 'expired')`),
    ],
  )
  .enableRLS();

/**
 * School items read from a portal with a saved login, the last good snapshot per child and
 * platform. Shaped like the School page's `school_items` (feat/school-page, ADR-0023) so they merge
 * there as a `portal` source; until then the School page reads them through
 * `school_portal_items`. Titles come from the portal and are untrusted.
 */
export const schoolPortalItems = app
  .table(
    "school_portal_items",
    {
      id: id(),
      householdId: uuid("household_id")
        .notNull()
        .references(() => households.id, { onDelete: "cascade" }),
      childMemberId: uuid("child_member_id")
        .notNull()
        .references(() => householdMembers.id, { onDelete: "cascade" }),
      itemId: uuid("item_id")
        .notNull()
        .references(() => vaultItems.id, { onDelete: "cascade" }),
      kind: text("kind").notNull(),
      title: text("title").notNull(),
      subject: text("subject"),
      dueAt: timestamp("due_at", { withTimezone: true }),
      status: text("status"),
      grade: text("grade"),
      /** "SLS", "Google Classroom", … */
      sourceLabel: text("source_label").notNull(),
      externalId: text("external_id").notNull(),
      seenAt: timestamp("seen_at", { withTimezone: true }).notNull().defaultNow(),
      removedAt: timestamp("removed_at", { withTimezone: true }),
    },
    (t) => [
      uniqueIndex("school_portal_items_uq").on(t.itemId, t.externalId),
      index("school_portal_items_child_idx").on(t.childMemberId, t.dueAt),
      check("school_portal_items_kind", sql`${t.kind} in ('assignment', 'test', 'grade')`),
      check(
        "school_portal_items_status",
        sql`${t.status} is null or ${t.status} in ('due', 'late', 'done')`,
      ),
      check("school_portal_items_title", sql`length(${t.title}) between 1 and 200`),
    ],
  )
  .enableRLS();
