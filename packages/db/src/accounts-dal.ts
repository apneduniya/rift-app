import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { type Tx, withUser } from "./dal.js";
import { aiPlans, conversations, messages, users } from "./schema/index.js";

/** True if the user has a connected AI plan: their own, or one shared by their household. */
export async function hasConnectedPlan(db: Database, userId: string): Promise<boolean> {
  const rows = await withUser(db, userId, (tx) =>
    tx
      .select({ id: aiPlans.id })
      .from(aiPlans)
      .where(sql`${aiPlans.status} = 'connected'`)
      .limit(1),
  );
  return rows.length > 0;
}

/** True if the user has a connected AI plan of their own (a plan shared with them doesn't count). */
export async function hasOwnConnectedPlan(db: Database, userId: string): Promise<boolean> {
  const rows = await withUser(db, userId, (tx) =>
    tx
      .select({ id: aiPlans.id })
      .from(aiPlans)
      .where(and(eq(aiPlans.ownerUserId, userId), sql`${aiPlans.status} = 'connected'`))
      .limit(1),
  );
  return rows.length > 0;
}

/**
 * Which plan a user's turn runs on, the one rule for every turn (ADR-0005, choosing between two
 * plans), in the user's own RLS: connected plans only (a signed-out one is skipped); their own
 * before one a parent shares; among their own, one not at its usage limit first, then the one they
 * prefer (Settings), then the one connected first. `ownOnly`: their own plans only (profile scan,
 * school mail). Null without one.
 */
export async function choosePlanProvider(
  tx: Tx,
  userId: string,
  opts: { ownOnly?: boolean } = {},
): Promise<"claude" | "codex" | null> {
  const connected = sql`${aiPlans.status} = 'connected'`;
  const [plan] = await tx
    .select({ provider: aiPlans.provider })
    .from(aiPlans)
    .where(opts.ownOnly ? and(connected, eq(aiPlans.ownerUserId, userId)) : connected)
    .orderBy(
      sql`${aiPlans.ownerUserId} = ${userId} desc`,
      sql`coalesce(${aiPlans.limitedUntil} <= now(), true) desc`,
      sql`${aiPlans.preferred} desc`,
      asc(aiPlans.createdAt),
    )
    .limit(1);
  return plan?.provider ?? null;
}

/**
 * Which CLI the user's turns run on (`choosePlanProvider`): for the gateway's box wake and media
 * hand-off. Null without a connected plan.
 */
export async function planProvider(
  db: Database,
  userId: string,
): Promise<"claude" | "codex" | null> {
  return withUser(db, userId, (tx) => choosePlanProvider(tx, userId));
}

/** True while the user is still setting up in the portal (the gateway answers with a fixed script). */
export async function isSettingUp(db: Database, userId: string): Promise<boolean> {
  const [u] = await withUser(db, userId, (tx) =>
    tx.select({ status: users.status }).from(users).where(eq(users.id, userId)),
  );
  return u?.status === "onboarding";
}

/**
 * The text of the last message Otie sent in this user's private chat (null if none, or if it was
 * built from outside content, like a portal read's summary: its words are the portal's).
 */
export async function lastPrivateOutbound(db: Database, userId: string): Promise<string | null> {
  const rows = await withUser(db, userId, (tx) =>
    tx
      .select({ text: messages.text, untrusted: messages.untrustedSource })
      .from(messages)
      .innerJoin(conversations, eq(conversations.id, messages.conversationId))
      .where(
        and(
          eq(conversations.userId, userId),
          isNull(conversations.groupId),
          eq(messages.direction, "outbound"),
        ),
      )
      .orderBy(desc(messages.sentAt))
      .limit(1),
  );
  const last = rows[0];
  return last && !last.untrusted ? last.text : null;
}
