import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  integer,
  pgPolicy,
  primaryKey,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  vector,
} from "drizzle-orm/pg-core";
import { app, id } from "./common.js";
import { chatGroups } from "./groups.js";
import { households, users } from "./identity.js";
import { visibleInScope, writableInScope } from "./scope.js";

export const visibility = app.enum("visibility", ["private", "household", "group"]);

/** How much the source of a fact is trusted (ADR-0008 "Trust and poisoning"). */
export const sourceTrust = app.enum("source_trust", [
  "user_direct",
  "household_adult",
  "group_message",
  "own_data",
  "email",
  "forward",
  "web",
  "import",
  "agent_inference",
]);

export const sourceType = app.enum("source_type", [
  "message",
  "group_message",
  "email",
  "event",
  "import",
  "user_edit",
  "web",
  "routine_run",
]);

export const factStatus = app.enum("fact_status", [
  "proposed",
  "inferred",
  "confirmed",
  "corrected",
  "forgotten",
  "quarantined",
  "merged",
  "expired",
]);

export const factKind = app.enum("fact_kind", [
  "identity",
  "relationship",
  "preference",
  "schedule",
  "goal",
  "commitment",
  "contact",
  "health",
  "standing_instruction",
  "other",
]);

/** The no-guess list: these exist only if the user states them, and stay private. */
export const sensitiveClass = app.enum("sensitive_class", [
  "health",
  "money",
  "religion",
  "family_problem",
  "work",
]);

/** Embedding size; fixed per migration (model choice: memory-design open question 6). */
export const EMBEDDING_DIMENSIONS = 1024;

const scoped = {
  ownerUserId: uuid("owner_user_id").references(() => users.id, { onDelete: "cascade" }),
  householdId: uuid("household_id").references(() => households.id, { onDelete: "cascade" }),
  groupId: uuid("group_id").references(() => chatGroups.id, { onDelete: "cascade" }),
  visibility: visibility("visibility").notNull(),
};

/** Where a fact came from. Holds ids and trust only, never the content itself. */
export const sourceRefs = app
  .table(
    "source_refs",
    {
      id: id(),
      ...scoped,
      sourceType: sourceType("source_type").notNull(),
      sourceId: text("source_id").notNull(),
      trust: sourceTrust("trust").notNull(),
      observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
      turnId: uuid("turn_id"),
      taintedTurn: boolean("tainted_turn").notNull().default(false),
    },
    (t) => [
      index("source_refs_owner_idx").on(t.ownerUserId, t.observedAt),
      pgPolicy("source_refs_read", { for: "select", using: visibleInScope(t) }),
      pgPolicy("source_refs_insert", { for: "insert", withCheck: writableInScope(t) }),
    ],
  )
  .enableRLS();

export const memoryFacts = app
  .table(
    "memory_facts",
    {
      id: id(),
      ...scoped,
      statement: text("statement").notNull(),
      statementHash: text("statement_hash").notNull(),
      kind: factKind("kind").notNull(),
      sensitiveClass: sensitiveClass("sensitive_class"),
      status: factStatus("status").notNull(),
      vouchedByUser: boolean("vouched_by_user").notNull().default(false),
      confidence: real("confidence").notNull(),
      freshness: real("freshness").notNull().default(1),
      revision: integer("revision").notNull().default(1),
      numSeen: integer("num_seen").notNull().default(1),
      observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
      lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull(),
      lastConfirmedAt: timestamp("last_confirmed_at", { withTimezone: true }),
      validFrom: timestamp("valid_from", { withTimezone: true }),
      validTo: timestamp("valid_to", { withTimezone: true }),
      forgetAfter: timestamp("forget_after", { withTimezone: true }),
      supersededBy: uuid("superseded_by").references((): AnyPgColumn => memoryFacts.id),
      primarySourceId: uuid("primary_source_id")
        .notNull()
        .references(() => sourceRefs.id),
      embedding: vector("embedding", { dimensions: EMBEDDING_DIMENSIONS }),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
      updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
      check(
        "memory_facts_group_iff_group_id",
        sql`(${t.visibility} = 'group') = (${t.groupId} is not null)`,
      ),
      check(
        "memory_facts_owner_unless_group",
        sql`${t.visibility} = 'group' or ${t.ownerUserId} is not null`,
      ),
      check(
        "memory_facts_household_iff_household_id",
        sql`(${t.visibility} = 'household') = (${t.householdId} is not null)`,
      ),
      check(
        "memory_facts_sensitive_stays_private",
        sql`${t.sensitiveClass} is null or ${t.visibility} = 'private'`,
      ),
      check("memory_facts_confidence_range", sql`${t.confidence} between 0 and 1`),
      uniqueIndex("memory_facts_live_statement_uq")
        .on(sql`coalesce(${t.ownerUserId}, ${t.groupId})`, t.statementHash)
        .where(sql`${t.status} in ('proposed', 'inferred', 'confirmed')`),
      index("memory_facts_embedding_idx").using("hnsw", t.embedding.op("vector_cosine_ops")),
      index("memory_facts_search_idx").using("gin", sql`to_tsvector('simple', ${t.statement})`),
      index("memory_facts_owner_status_idx").on(t.ownerUserId, t.status),
      pgPolicy("memory_facts_read", {
        for: "select",
        using: sql`${t.status} not in ('forgotten', 'quarantined', 'merged') and ${visibleInScope(t)}`,
      }),
      pgPolicy("memory_facts_insert", { for: "insert", withCheck: writableInScope(t) }),
      // Edits only by the adult who stated the fact, in a 1:1 turn; status changes that hide a fact
      // (forget) go through app_private.forget_fact, because an UPDATE can't hide its own row.
      pgPolicy("memory_facts_update", {
        for: "update",
        using: sql`app_private.current_scope() = 'private' and ${t.ownerUserId} = app_private.current_user_id() and ${visibleInScope(t)}`,
        withCheck: sql`${t.status} not in ('forgotten', 'quarantined', 'merged') and ${writableInScope(t)}`,
      }),
    ],
  )
  .enableRLS();

/** Every observation of a fact, for reinforcement and "how do you know that?". */
export const memoryFactSources = app
  .table(
    "memory_fact_sources",
    {
      factId: uuid("fact_id")
        .notNull()
        .references(() => memoryFacts.id, { onDelete: "cascade" }),
      sourceId: uuid("source_id")
        .notNull()
        .references(() => sourceRefs.id, { onDelete: "cascade" }),
      evidenceQuote: text("evidence_quote").notNull(),
    },
    (t) => [
      primaryKey({ columns: [t.factId, t.sourceId] }),
      pgPolicy("memory_fact_sources_via_fact", {
        for: "all",
        using: sql`exists (select 1 from app.memory_facts f where f.id = ${t.factId})`,
        withCheck: sql`exists (select 1 from app.memory_facts f where f.id = ${t.factId})`,
      }),
    ],
  )
  .enableRLS();

export const entityKind = app.enum("entity_kind", [
  "person",
  "pet",
  "place",
  "org",
  "school",
  "activity",
]);

/** People, places and organisations. Deliberately no summary or profile column (no dossiers). */
export const entities = app
  .table(
    "entities",
    {
      id: id(),
      ...scoped,
      kind: entityKind("kind").notNull(),
      displayName: text("display_name").notNull(),
      riftUserId: uuid("rift_user_id").references(() => users.id, { onDelete: "set null" }),
      isMinor: boolean("is_minor").notNull().default(false),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
      check(
        "entities_group_iff_group_id",
        sql`(${t.visibility} = 'group') = (${t.groupId} is not null)`,
      ),
      pgPolicy("entities_read", { for: "select", using: visibleInScope(t) }),
      pgPolicy("entities_insert", { for: "insert", withCheck: writableInScope(t) }),
      pgPolicy("entities_update", {
        for: "update",
        using: sql`app_private.current_scope() = 'private' and ${t.ownerUserId} = app_private.current_user_id() and ${visibleInScope(t)}`,
        withCheck: writableInScope(t),
      }),
    ],
  )
  .enableRLS();

export const aliasType = app.enum("alias_type", ["name", "nickname", "role"]);

/** Role aliases ("my son") are speaker-relative: `speaker_user_id` says whose son. */
export const entityAliases = app
  .table(
    "entity_aliases",
    {
      id: id(),
      entityId: uuid("entity_id")
        .notNull()
        .references(() => entities.id, { onDelete: "cascade" }),
      alias: text("alias").notNull(),
      aliasType: aliasType("alias_type").notNull(),
      speakerUserId: uuid("speaker_user_id").references(() => users.id, { onDelete: "cascade" }),
    },
    (t) => [
      check(
        "entity_aliases_role_has_speaker",
        sql`${t.aliasType} <> 'role' or ${t.speakerUserId} is not null`,
      ),
      index("entity_aliases_trgm_idx").using("gin", t.alias.op("gin_trgm_ops")),
      pgPolicy("entity_aliases_via_entity", {
        for: "all",
        using: sql`exists (select 1 from app.entities e where e.id = ${t.entityId})`,
        withCheck: sql`exists (select 1 from app.entities e where e.id = ${t.entityId})`,
      }),
    ],
  )
  .enableRLS();

export const factEntityRole = app.enum("fact_entity_role", ["subject", "object", "mention"]);

export const factEntities = app
  .table(
    "fact_entities",
    {
      factId: uuid("fact_id")
        .notNull()
        .references(() => memoryFacts.id, { onDelete: "cascade" }),
      entityId: uuid("entity_id")
        .notNull()
        .references(() => entities.id, { onDelete: "cascade" }),
      role: factEntityRole("role").notNull(),
    },
    (t) => [
      primaryKey({ columns: [t.factId, t.entityId, t.role] }),
      index("fact_entities_entity_idx").on(t.entityId),
      pgPolicy("fact_entities_via_fact", {
        for: "all",
        using: sql`exists (select 1 from app.memory_facts f where f.id = ${t.factId})`,
        withCheck: sql`exists (select 1 from app.memory_facts f where f.id = ${t.factId})
        and exists (select 1 from app.entities e where e.id = ${t.entityId})`,
      }),
    ],
  )
  .enableRLS();
