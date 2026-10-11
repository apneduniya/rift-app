import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgPolicy,
  primaryKey,
  text,
  timestamp,
  uuid,
  vector,
} from "drizzle-orm/pg-core";
import { app, currentUserId, id } from "./common.js";
import { chatGroups } from "./groups.js";
import { households, users } from "./identity.js";
import { EMBEDDING_DIMENSIONS, memoryFacts, visibility } from "./memory.js";
import { visibleInScope, writableInScope } from "./scope.js";

const scoped = {
  ownerUserId: uuid("owner_user_id").references(() => users.id, { onDelete: "cascade" }),
  householdId: uuid("household_id").references(() => households.id, { onDelete: "cascade" }),
  groupId: uuid("group_id").references(() => chatGroups.id, { onDelete: "cascade" }),
  visibility: visibility("visibility").notNull(),
};

export const episodeKind = app.enum("episode_kind", [
  "conversation",
  "routine_run",
  "group_window",
  "task",
  "monthly_rollup",
]);

/** A summarised stretch of conversation or a routine run (ADR-0008 episodic log). */
export const episodes = app
  .table(
    "episodes",
    {
      id: id(),
      ...scoped,
      kind: episodeKind("kind").notNull(),
      title: text("title"),
      summary: text("summary"),
      startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
      endedAt: timestamp("ended_at", { withTimezone: true }).notNull(),
      observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
      embedding: vector("embedding", { dimensions: EMBEDDING_DIMENSIONS }),
      /** Set when a fact it was built from is forgotten; the nightly job rewrites or drops it. */
      dirty: boolean("dirty").notNull().default(false),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
      check(
        "episodes_group_iff_group_id",
        sql`(${t.visibility} = 'group') = (${t.groupId} is not null)`,
      ),
      index("episodes_owner_time_idx").on(t.ownerUserId, t.startedAt),
      index("episodes_embedding_idx").using("hnsw", t.embedding.op("vector_cosine_ops")),
      pgPolicy("episodes_read", { for: "select", using: visibleInScope(t) }),
      pgPolicy("episodes_insert", { for: "insert", withCheck: writableInScope(t) }),
    ],
  )
  .enableRLS();

export const episodeFacts = app
  .table(
    "episode_facts",
    {
      episodeId: uuid("episode_id")
        .notNull()
        .references(() => episodes.id, { onDelete: "cascade" }),
      factId: uuid("fact_id")
        .notNull()
        .references(() => memoryFacts.id, { onDelete: "cascade" }),
    },
    (t) => [
      primaryKey({ columns: [t.episodeId, t.factId] }),
      pgPolicy("episode_facts_via_episode", {
        for: "all",
        using: sql`exists (select 1 from app.episodes e where e.id = ${t.episodeId})`,
        withCheck: sql`exists (select 1 from app.episodes e where e.id = ${t.episodeId})`,
      }),
    ],
  )
  .enableRLS();

export const procedureStatus = app.enum("procedure_status", ["active", "paused", "retired"]);
export const procedureOrigin = app.enum("procedure_origin", ["user_stated", "offer_accepted"]);

/** "How we do things", stated by the user. Never acts as a permission (ADR-0008, ADR-0010). */
export const procedures = app
  .table(
    "procedures",
    {
      id: id(),
      userId: uuid("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      appliesTo: text("applies_to").notNull(),
      instruction: text("instruction").notNull(),
      status: procedureStatus("status").notNull().default("active"),
      origin: procedureOrigin("origin").notNull(),
      sourceFactId: uuid("source_fact_id").references(() => memoryFacts.id, {
        onDelete: "set null",
      }),
      timesApplied: integer("times_applied").notNull().default(0),
      version: integer("version").notNull().default(1),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
      check("procedures_short", sql`length(${t.instruction}) <= 300`),
      pgPolicy("procedures_owner", {
        for: "all",
        using: sql`${t.userId} = ${currentUserId}`,
        withCheck: sql`${t.userId} = ${currentUserId}`,
      }),
    ],
  )
  .enableRLS();

export const reviewKind = app.enum("review_kind", [
  "proposed_batch",
  "conflict",
  "stale",
  "entity_merge",
  "procedure_offer",
  "quarantine_notice",
]);
export const reviewStatus = app.enum("review_status", [
  "queued",
  "asked",
  "answered",
  "expired",
  "declined",
]);

/** The in-chat review queue (replaces a portal memory list; Adarsh, 2026-10-12). */
export const memoryReviewItems = app
  .table(
    "memory_review_items",
    {
      id: id(),
      userId: uuid("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      kind: reviewKind("kind").notNull(),
      factIds: uuid("fact_ids")
        .array()
        .notNull()
        .default(sql`'{}'::uuid[]`),
      payload: jsonb("payload").notNull().default({}),
      priority: integer("priority").notNull().default(0),
      status: reviewStatus("status").notNull().default("queued"),
      askedAt: timestamp("asked_at", { withTimezone: true }),
      expiresAt: timestamp("expires_at", { withTimezone: true }),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
      check(
        "memory_review_batch_size",
        sql`${t.kind} <> 'proposed_batch' or cardinality(${t.factIds}) between 1 and 5`,
      ),
      index("memory_review_user_status_idx").on(t.userId, t.status),
      pgPolicy("memory_review_owner", {
        for: "all",
        using: sql`${t.userId} = ${currentUserId}`,
        withCheck: sql`${t.userId} = ${currentUserId}`,
      }),
    ],
  )
  .enableRLS();

/** Versions of the always-in-context profile mirrored into the box (rebuilt at most daily). */
export const profileVersions = app
  .table(
    "profile_versions",
    {
      id: id(),
      userId: uuid("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      /** `me`, or `group:<id>` for a group workspace. */
      scope: text("scope").notNull(),
      blocks: jsonb("blocks").notNull(),
      tokenCount: integer("token_count").notNull(),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
      mirroredAt: timestamp("mirrored_at", { withTimezone: true }),
    },
    (t) => [
      index("profile_versions_user_scope_idx").on(t.userId, t.scope, t.createdAt),
      pgPolicy("profile_versions_owner", {
        for: "all",
        using: sql`${t.userId} = ${currentUserId}`,
        withCheck: sql`${t.userId} = ${currentUserId}`,
      }),
    ],
  )
  .enableRLS();

/** Which memories each reply used: powers "why did you say that?" (ADR-0008, v1). */
export const turnMemoryUse = app
  .table(
    "turn_memory_use",
    {
      turnId: uuid("turn_id").notNull(),
      userId: uuid("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      factId: uuid("fact_id").references(() => memoryFacts.id, { onDelete: "cascade" }),
      procedureId: uuid("procedure_id").references(() => procedures.id, { onDelete: "cascade" }),
      episodeId: uuid("episode_id").references(() => episodes.id, { onDelete: "cascade" }),
      rank: integer("rank").notNull(),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
      check(
        "turn_memory_use_one_target",
        sql`num_nonnulls(${t.factId}, ${t.procedureId}, ${t.episodeId}) = 1`,
      ),
      index("turn_memory_use_turn_idx").on(t.turnId),
      pgPolicy("turn_memory_use_owner", {
        for: "all",
        using: sql`${t.userId} = ${currentUserId}`,
        withCheck: sql`${t.userId} = ${currentUserId}`,
      }),
    ],
  )
  .enableRLS();
