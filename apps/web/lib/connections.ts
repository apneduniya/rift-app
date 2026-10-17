import "server-only";
import { accountLabel, APP_TOOLKITS } from "@rift/core";
import {
  type AccountSharing,
  type AppAccountRow,
  appAccounts,
  type Database,
  deleteAppAccounts,
  setAccountEmail,
  setAccountSharing,
  withUser,
} from "@rift/db";
import type { AppConnector } from "./composio";

/**
 * The Connections page's data (ADR-0019 as built; MVP scope Part 6 "Connections", flow E7): a
 * person's mail, calendar and Teams accounts, one entry per address, each with its apps, status,
 * what the family sees, reconnect and remove. Server-side only; Composio's ids never leave here.
 */
export type ConnectionStatus = "ok" | "needs_reauth" | "revoked";

export interface ConnectionApp {
  /** Toolkit slug, e.g. "gmail" (what reconnect takes). */
  toolkit: string;
  name: string;
  status: ConnectionStatus;
}

export interface Connection {
  /** The address, or a stand-in until it is known. */
  account: string;
  provider: "Google" | "Microsoft" | "Other";
  apps: ConnectionApp[];
  /** The worst status of its apps: anything not ok needs reconnecting. */
  status: ConnectionStatus;
  sharing: AccountSharing;
}

const RANK: Record<ConnectionStatus, number> = { ok: 0, needs_reauth: 1, revoked: 2 };

/** Newest connection per (address, app): a reconnect replaces the older one in the list. */
function latest(rows: readonly AppAccountRow[]): AppAccountRow[] {
  const seen = new Map<string, AppAccountRow>();
  for (const r of rows) seen.set(`${accountLabel(r)}\n${r.toolkit}`, r);
  return [...seen.values()];
}

/**
 * Fills in addresses not yet known (best effort, from each app's read-only profile), so accounts
 * show by address and an account's apps group together.
 */
async function labelled(
  db: Database,
  connector: AppConnector,
  userId: string,
): Promise<AppAccountRow[]> {
  const rows = await withUser(db, userId, (tx) => appAccounts(tx));
  for (const row of rows) {
    if (row.email !== null || row.status !== "ok") continue;
    const email = await connector.address(userId, row.externalAccountId, row.toolkit);
    if (!email) continue;
    await withUser(db, userId, (tx) => setAccountEmail(tx, row.id, email));
    row.email = email.trim().toLowerCase();
  }
  return rows;
}

export async function listConnections(
  db: Database,
  connector: AppConnector,
  userId: string,
): Promise<Connection[]> {
  const byAccount = new Map<string, Connection>();
  for (const row of latest(await labelled(db, connector, userId))) {
    const account = accountLabel(row);
    const provider = APP_TOOLKITS[row.toolkit]?.provider;
    const entry = byAccount.get(account) ?? {
      account,
      provider: provider === "google" ? "Google" : provider === "microsoft" ? "Microsoft" : "Other",
      apps: [],
      status: "ok",
      sharing: row.sharing,
    };
    entry.apps.push({
      toolkit: row.toolkit,
      name: APP_TOOLKITS[row.toolkit]?.name ?? row.toolkit,
      status: row.status,
    });
    if (RANK[row.status] > RANK[entry.status]) entry.status = row.status;
    byAccount.set(account, entry);
  }
  return [...byAccount.values()];
}

/** "Family items" or "busy or free only", for every app on that address. False if not theirs. */
export async function setConnectionSharing(
  db: Database,
  userId: string,
  account: string,
  sharing: AccountSharing,
): Promise<boolean> {
  return (await withUser(db, userId, (tx) => setAccountSharing(tx, account, sharing))) > 0;
}

/**
 * Removes an account: deletes each of its connections at Composio (which revokes the tokens
 * there), then our rows. A connection Composio couldn't delete keeps its row so the person can
 * try again. Deleting what Rift already read from the account is a follow-up (flow E7).
 */
export async function removeConnection(
  db: Database,
  connector: AppConnector,
  userId: string,
  account: string,
): Promise<{ removed: number; failed: number }> {
  const rows = (await withUser(db, userId, (tx) => appAccounts(tx))).filter(
    (r) => accountLabel(r).toLowerCase() === account.trim().toLowerCase(),
  );
  const gone: string[] = [];
  for (const row of rows) {
    try {
      await connector.remove(row.externalAccountId);
      gone.push(row.id);
    } catch {
      // Left in place; the page shows it still connected.
    }
  }
  const removed = await withUser(db, userId, (tx) => deleteAppAccounts(tx, gone));
  return { removed, failed: rows.length - gone.length };
}

/**
 * After a reconnect (a fresh connection for the same address and app), retires the older
 * connections it replaces, at Composio and here. Call once the new connection has its address.
 */
export async function retireReplaced(
  db: Database,
  connector: AppConnector,
  userId: string,
  externalAccountId: string,
): Promise<number> {
  const rows = await withUser(db, userId, (tx) => appAccounts(tx));
  const fresh = rows.find((r) => r.externalAccountId === externalAccountId);
  if (!fresh?.email) return 0;
  const old = rows.filter(
    (r) => r.id !== fresh.id && r.toolkit === fresh.toolkit && r.email === fresh.email,
  );
  const gone: string[] = [];
  for (const r of old) {
    try {
      await connector.remove(r.externalAccountId);
      gone.push(r.id);
    } catch {
      // Still listed once (the newest wins); removal can be retried.
    }
  }
  return withUser(db, userId, (tx) => deleteAppAccounts(tx, gone));
}

/** Labels a just-recorded connection and retires what it replaced (best effort). */
export async function settleNewConnection(
  db: Database,
  connector: AppConnector,
  userId: string,
  toolkit: string,
  externalAccountId: string,
): Promise<string | null> {
  const email = await connector.address(userId, externalAccountId, toolkit);
  if (!email) return null;
  const [row] = (await withUser(db, userId, (tx) => appAccounts(tx, [toolkit]))).filter(
    (r) => r.externalAccountId === externalAccountId,
  );
  if (!row) return null;
  await withUser(db, userId, (tx) => setAccountEmail(tx, row.id, email));
  await retireReplaced(db, connector, userId, externalAccountId);
  return email;
}
