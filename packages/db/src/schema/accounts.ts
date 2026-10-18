import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  pgPolicy,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { app, currentUserId, id, timestamps } from "./common.js";
import { households, users } from "./identity.js";

export const accountProvider = app.enum("account_provider", ["google", "composio"]);
export const accountLabel = app.enum("account_label", ["personal", "work", "other"]);
export const accountStatus = app.enum("account_status", ["ok", "needs_reauth", "revoked"]);
/**
 * What the family sees from an account (per account, chosen by its owner): items relevant to the
 * family, or only when the person is busy or free. Defaults to the more private choice.
 */
export const accountSharing = app.enum("account_sharing", ["family_items", "busy_free"]);

/**
 * A connected app account. `google`: Rift's own Google OAuth (ADR-0009); the refresh token is
 * stored only as an envelope from `@rift/crypto`, bound to this row's id and owner. `composio`:
 * an app connected through Composio (ADR-0019) — Composio holds the tokens, Rift stores only the
 * toolkit and Composio's connected account id (`external_account_id`), never a token.
 */
export const connectedAccounts = app
  .table(
    "connected_accounts",
    {
      id: id(),
      userId: uuid("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      provider: accountProvider("provider").notNull(),
      providerAccountId: text("provider_account_id").notNull(),
      /**
       * The account's address: the label the person and the agent use to tell accounts apart
       * ("priya@example.com"). Composio rows get it from the app's own profile; null until known.
       */
      email: text("email"),
      /** Composio toolkit slug, e.g. "googlecalendar", "gmail", "outlook" (composio rows). */
      toolkit: text("toolkit"),
      /** Composio's connected account id (composio rows). */
      externalAccountId: text("external_account_id"),
      label: accountLabel("label").notNull().default("personal"),
      sharing: accountSharing("sharing").notNull().default("busy_free"),
      scopes: text("scopes").array().notNull(),
      refreshTokenEnvelope: text("refresh_token_envelope"),
      status: accountStatus("status").notNull().default("ok"),
      lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),
      ...timestamps,
    },
    (t) => [
      uniqueIndex("connected_accounts_provider_account_uq").on(
        t.userId,
        t.provider,
        t.providerAccountId,
      ),
      check(
        "connected_accounts_composio_shape",
        sql`${t.provider}::text <> 'composio' or (${t.toolkit} is not null and ${t.externalAccountId} is not null and ${t.refreshTokenEnvelope} is null)`,
      ),
      check(
        "connected_accounts_envelope_shape",
        sql`${t.refreshTokenEnvelope} is null or ${t.refreshTokenEnvelope} like '{"v":1,%'`,
      ),
      pgPolicy("connected_accounts_owner", {
        for: "all",
        using: sql`${t.userId} = ${currentUserId}`,
        withCheck: sql`${t.userId} = ${currentUserId}`,
      }),
    ],
  )
  .enableRLS();

export const aiProvider = app.enum("ai_provider", ["claude", "codex"]);
export const aiPlanStatus = app.enum("ai_plan_status", [
  "connecting",
  "connected",
  "signed_out",
  "removed",
]);

/**
 * A connected Claude or ChatGPT/Codex plan and its box workspace (ADR-0005, ADR-0016 §1a).
 * Holds no credentials: sign-in lives only inside the box. Shared with the owner's household when
 * `shared_with_household` is set; members can see that it exists and use it, not change it.
 */
export const aiPlans = app
  .table(
    "ai_plans",
    {
      id: id(),
      ownerUserId: uuid("owner_user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      householdId: uuid("household_id").references(() => households.id, { onDelete: "set null" }),
      provider: aiProvider("provider").notNull(),
      planType: text("plan_type"),
      status: aiPlanStatus("status").notNull().default("connecting"),
      sharedWithHousehold: boolean("shared_with_household").notNull().default(false),
      /** The substrate's machine id for this workspace (Boat in v1). */
      boxId: text("box_id"),
      signedInAt: timestamp("signed_in_at", { withTimezone: true }),
      /**
       * The owner's pick of which of their plans Otie uses first (Settings). Without one, the plan
       * connected first (`created_at`) goes first (ADR-0005, choosing between two plans).
       */
      preferred: boolean("preferred").notNull().default(false),
      /** The plan hit its usage limit; skipped for the owner's turns until then (reset time). */
      limitedUntil: timestamp("limited_until", { withTimezone: true }),
      ...timestamps,
    },
    (t) => [
      check(
        "ai_plans_shared_needs_household",
        sql`not ${t.sharedWithHousehold} or ${t.householdId} is not null`,
      ),
      index("ai_plans_owner_idx").on(t.ownerUserId),
      uniqueIndex("ai_plans_one_live_per_provider_uq")
        .on(t.ownerUserId, t.provider)
        .where(sql`${t.status} <> 'removed'`),
      pgPolicy("ai_plans_read", {
        for: "select",
        using: sql`${t.ownerUserId} = ${currentUserId}
        or (${t.sharedWithHousehold} and ${t.householdId} in (select app_private.my_household_ids()))`,
      }),
      pgPolicy("ai_plans_owner_insert", {
        for: "insert",
        withCheck: sql`${t.ownerUserId} = ${currentUserId}`,
      }),
      pgPolicy("ai_plans_owner_update", {
        for: "update",
        using: sql`${t.ownerUserId} = ${currentUserId}`,
        withCheck: sql`${t.ownerUserId} = ${currentUserId}`,
      }),
    ],
  )
  .enableRLS();
