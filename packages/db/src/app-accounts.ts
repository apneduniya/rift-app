import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { Tx } from "./dal.js";
import { connectedAccounts } from "./schema/accounts.js";

/**
 * The current user's app connections through Composio (ADR-0019), for the toolhost and the
 * portal's Connections page. Runs inside `withUser`, so RLS limits every query to the owner. One
 * account (an email address) can have several rows: one per toolkit (Gmail and Google Calendar).
 */
export type AccountSharing = (typeof connectedAccounts.$inferSelect)["sharing"];

export interface AppAccountRow {
  id: string;
  toolkit: string;
  /** Composio's connected account id: server-side only, never shown to the model. */
  externalAccountId: string;
  /** The account's email address, the label people and the agent see; null until known. */
  email: string | null;
  sharing: AccountSharing;
  status: (typeof connectedAccounts.$inferSelect)["status"];
  createdAt: Date;
}

/** Every Composio connection of the current user, oldest first (optionally for some toolkits). */
export async function appAccounts(tx: Tx, toolkits?: readonly string[]): Promise<AppAccountRow[]> {
  const rows = await tx
    .select({
      id: connectedAccounts.id,
      toolkit: connectedAccounts.toolkit,
      externalAccountId: connectedAccounts.externalAccountId,
      email: connectedAccounts.email,
      sharing: connectedAccounts.sharing,
      status: connectedAccounts.status,
      createdAt: connectedAccounts.createdAt,
    })
    .from(connectedAccounts)
    .where(
      and(
        eq(connectedAccounts.provider, "composio"),
        toolkits ? inArray(connectedAccounts.toolkit, [...toolkits]) : undefined,
      ),
    )
    .orderBy(asc(connectedAccounts.createdAt), asc(connectedAccounts.id));
  return rows.flatMap((r) =>
    r.toolkit && r.externalAccountId
      ? [{ ...r, toolkit: r.toolkit, externalAccountId: r.externalAccountId }]
      : [],
  );
}

/**
 * Records a connection's email address once it is known. Only fills an empty label, so a
 * reconnect can't silently relabel an account. A new account with the same address as an
 * existing one takes that account's sharing choice.
 */
export async function setAccountEmail(tx: Tx, id: string, email: string): Promise<void> {
  const address = email.trim().toLowerCase();
  const [same] = await tx
    .select({ sharing: connectedAccounts.sharing })
    .from(connectedAccounts)
    .where(and(eq(connectedAccounts.provider, "composio"), eq(connectedAccounts.email, address)))
    .limit(1);
  await tx
    .update(connectedAccounts)
    .set({ email: address, ...(same ? { sharing: same.sharing } : {}) })
    .where(and(eq(connectedAccounts.id, id), isNull(connectedAccounts.email)));
}

/** What the family sees from one account (every app on that address). Returns rows changed. */
export async function setAccountSharing(
  tx: Tx,
  email: string,
  sharing: AccountSharing,
): Promise<number> {
  const rows = await tx
    .update(connectedAccounts)
    .set({ sharing })
    .where(
      and(
        eq(connectedAccounts.provider, "composio"),
        eq(connectedAccounts.email, email.trim().toLowerCase()),
      ),
    )
    .returning({ id: connectedAccounts.id });
  return rows.length;
}

/**
 * Marks these working connections of the current user as needing a reconnect (OT-061: connected
 * without the scope they exist for). Returns only the rows this call moved from `ok`, so a caller
 * can tell the person once.
 */
export async function markAppsNeedReauth(
  tx: Tx,
  ids: readonly string[],
): Promise<Array<{ id: string; toolkit: string }>> {
  if (ids.length === 0) return [];
  const rows = await tx
    .update(connectedAccounts)
    .set({ status: "needs_reauth" })
    .where(
      and(
        eq(connectedAccounts.provider, "composio"),
        eq(connectedAccounts.status, "ok"),
        inArray(connectedAccounts.id, [...ids]),
      ),
    )
    .returning({ id: connectedAccounts.id, toolkit: connectedAccounts.toolkit });
  return rows.map((r) => ({ id: r.id, toolkit: r.toolkit ?? "" }));
}

/** Deletes these connection rows of the current user; returns how many went. */
export async function deleteAppAccounts(tx: Tx, ids: readonly string[]): Promise<number> {
  if (ids.length === 0) return 0;
  const rows = await tx
    .delete(connectedAccounts)
    .where(and(eq(connectedAccounts.provider, "composio"), inArray(connectedAccounts.id, [...ids])))
    .returning({ id: connectedAccounts.id });
  return rows.length;
}
