import { sql } from "drizzle-orm";
import { index, jsonb, pgPolicy, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { app, currentUserId, id, timestamps } from "./common.js";
import { conversations } from "./messaging.js";
import { users } from "./identity.js";

export const turnStatus = app.enum("turn_status", [
  "assembling",
  "dispatched",
  "running",
  "completed",
  "failed",
  "interrupted",
  /**
   * The agent finished but no reply reached the person who was waiting for one (every reply tool
   * refused or failed, or none called): Otie sent its fixed fallback instead (ADR-0006 as built).
   */
  "no_reply",
]);

/**
 * One agent turn. `dispatched` is recorded in its own step before the box is called, so a
 * recovered workflow never calls the box twice for the same turn (ADR-0006, ADR-0016 §4.6).
 */
export const turns = app
  .table(
    "turns",
    {
      id: id(),
      userId: uuid("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      conversationId: uuid("conversation_id")
        .notNull()
        .references(() => conversations.id, { onDelete: "cascade" }),
      status: turnStatus("status").notNull().default("assembling"),
      provider: text("provider"),
      /**
       * Outcome for the run log: error code, numbers of tool calls, and for `no_reply` why
       * (`noReply.reason`, the reply tools that failed); never content.
       */
      outcome: jsonb("outcome"),
      /**
       * Set by the toolhost before a tool with untrusted output (mail, calendar, Teams, Family
       * Week, School, a school portal) runs: every later call in the turn is tainted (ADR-0010 §4,
       * sticky taint). Never cleared.
       */
      taintedAt: timestamp("tainted_at", { withTimezone: true }),
      ...timestamps,
    },
    (t) => [
      index("turns_conversation_idx").on(t.conversationId, t.createdAt),
      pgPolicy("turns_owner", {
        for: "all",
        using: sql`${t.userId} = ${currentUserId}`,
        withCheck: sql`${t.userId} = ${currentUserId}`,
      }),
    ],
  )
  .enableRLS();

/** The CLI's session (Claude) or thread (Codex) id per user, provider and folder, for resume. */
export const cliSessions = app
  .table(
    "cli_sessions",
    {
      id: id(),
      userId: uuid("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      provider: text("provider").notNull(),
      /** `me` or `group:<id>` (ADR-0016 §1a). */
      scope: text("scope").notNull(),
      resumeId: text("resume_id").notNull(),
      /**
       * Set when the session is replaced (the CLI started a new one), or rotated after it was
       * tainted and then idle (ADR-0010 as built, session taint): the next turn starts fresh.
       */
      retiredAt: timestamp("retired_at", { withTimezone: true }),
      /**
       * A turn in this session had untrusted content (from the start or from a tool), so it is
       * still in the session's context: every turn that resumes it is tainted (ADR-0010 §4).
       */
      taintedAt: timestamp("tainted_at", { withTimezone: true }),
      /** The last turn that ran in this session: idle time is counted from here. */
      lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
      ...timestamps,
    },
    (t) => [
      uniqueIndex("cli_sessions_live_uq")
        .on(t.userId, t.provider, t.scope)
        .where(sql`${t.retiredAt} is null`),
      pgPolicy("cli_sessions_owner", {
        for: "all",
        using: sql`${t.userId} = ${currentUserId}`,
        withCheck: sql`${t.userId} = ${currentUserId}`,
      }),
    ],
  )
  .enableRLS();
