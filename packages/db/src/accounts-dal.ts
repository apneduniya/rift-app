import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { withUser } from "./dal.js";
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
 * Which CLI the user's turns run on: their own connected plan first, else one shared with their
 * household (the worker's turn routing, ADR-0005). Null without a connected plan.
 */
export async function planProvider(
  db: Database,
  userId: string,
): Promise<"claude" | "codex" | null> {
  const [plan] = await withUser(db, userId, (tx) =>
    tx
      .select({ provider: aiPlans.provider })
      .from(aiPlans)
      .where(sql`${aiPlans.status} = 'connected'`)
      .orderBy(sql`${aiPlans.ownerUserId} = ${userId} desc`)
      .limit(1),
  );
  return plan?.provider ?? null;
}

/** True while the user is still setting up in the portal (the gateway answers with a fixed script). */
export async function isSettingUp(db: Database, userId: string): Promise<boolean> {
  const [u] = await withUser(db, userId, (tx) =>
    tx.select({ status: users.status }).from(users).where(eq(users.id, userId)),
  );
  return u?.status === "onboarding";
}

/** The text of the last message Otie sent in this user's private chat (null if none). */
export async function lastPrivateOutbound(db: Database, userId: string): Promise<string | null> {
  const rows = await withUser(db, userId, (tx) =>
    tx
      .select({ text: messages.text })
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
  return rows[0]?.text ?? null;
}
