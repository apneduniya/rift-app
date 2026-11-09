import "server-only";
import { accountLabel, APP_TOOLKITS, uuidv7 } from "@rift/core";
import {
  type AccountSharing,
  accountItemCount,
  type AppAccountRow,
  appAccounts,
  type Database,
  deleteAppAccounts,
  forgetAccountData,
  forgetProfileAccount,
  forgetSchoolMail,
  forgetMailAlerts,
  forgetTripMail,
  mailAlertItemCount,
  myWhatsAppLink,
  profileAccountItemCount,
  repointProfileSources,
  repointSchoolMail,
  repointWeekConnection,
  schoolMailItemCount,
  tripMailItemCount,
  schema,
  setAccountEmail,
  setAccountSharing,
  type Tx,
  type WhatsAppLink,
  withUser,
} from "@rift/db";
import { and, asc, desc, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import type { AppConnector } from "./composio";

/** Calendar toolkits: what Family Week stores items from (ADR-0022). */
const CALENDARS: ReadonlySet<string> = new Set(["googlecalendar", "outlook"]);
/** Mail toolkits: what the School page reads school mail from (ADR-0024). */
const MAILBOXES: ReadonlySet<string> = new Set(["gmail", "outlook"]);

/**
 * Locks these connection rows until the transaction ends, first: a refresh or school mail run
 * storing what it read from one holds a key-share lock on it, so a removal waits for that store
 * to commit (and its forget then sees those rows), and a later store finds the row gone.
 */
async function lockConnections(tx: Tx, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  await tx
    .select({ id: schema.connectedAccounts.id })
    .from(schema.connectedAccounts)
    .where(inArray(schema.connectedAccounts.id, [...ids]))
    .for("update");
}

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
  return withUser(db, userId, async (tx) => {
    if ((await setAccountSharing(tx, account, sharing)) > 0) return true;
    // An account with no known address is listed by its label ("Gmail account 1a2b"): match
    // that, as removal does. Before this the choice was silently dropped (live run 2).
    const want = account.trim().toLowerCase();
    const ids = (await appAccounts(tx))
      .filter((r) => !r.email && accountLabel(r).toLowerCase() === want)
      .map((r) => r.id);
    if (ids.length === 0) return false;
    await tx
      .update(schema.connectedAccounts)
      .set({ sharing })
      .where(
        and(
          eq(schema.connectedAccounts.provider, "composio"),
          inArray(schema.connectedAccounts.id, ids),
        ),
      );
    return true;
  });
}

/**
 * Removes an account (flow E7): deletes each of its connections at Composio (which revokes the
 * tokens there), then our rows, then what Otie stored from it (`forgetAccountData`), and says so
 * in the person's chat. A connection Composio couldn't delete keeps its row so the person can try
 * again.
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
  const gone: AppAccountRow[] = [];
  for (const row of rows) {
    try {
      await connector.remove(row.externalAccountId);
      gone.push(row);
    } catch {
      // Left in place; the page shows it still connected.
    }
  }
  const removed = await withUser(db, userId, async (tx) => {
    const ids = gone.map((r) => r.id);
    await lockConnections(tx, ids);
    // What the profile scan found in it (ADR-0023): the sources read from these connections
    // (keyed by id, so a stand-in label filled in later still matches), and the candidates found
    // only there. Before the rows go. Facts the person already confirmed and saved stay theirs.
    if (gone.length > 0) await forgetProfileAccount(tx, account, ids);
    // Its calendar is gone: Family Week forgets what it read from it now (keyed by connection, so
    // items read under a stand-in label count too), even if another app on the same address (say
    // Teams) couldn't be removed yet. Before the rows go, while the ids still match.
    if (gone.some((r) => CALENDARS.has(r.toolkit))) await forgetAccountData(tx, account, ids);
    // Its mailbox is gone: the School page forgets the school mail read from it and the items
    // filed from that mail (ADR-0024), keyed the same way.
    if (gone.some((r) => MAILBOXES.has(r.toolkit))) {
      await forgetSchoolMail(tx, account, ids);
      // And the trip items filed from the person's mail (ADR-0029, Adarsh 2026-10-22). A trip
      // item doesn't record which mailbox it came from, so all of theirs go.
      await forgetTripMail(tx);
      // And the mail alerts read from it, with the tasks filed from them (ADR-0034).
      await forgetMailAlerts(tx, account, ids);
    }
    const n = await deleteAppAccounts(tx, ids);
    if (n > 0 && n === rows.length) await confirmInChat(tx, userId, account);
    return n;
  });
  return { removed, failed: rows.length - gone.length };
}

/**
 * How many items Otie stored from this account (the confirm screen says so): its Family Week
 * items (ADR-0022), the School items filed from its school mail (ADR-0024), the tasks filed from
 * its mail alerts (ADR-0034), the trip items filed
 * from the person's mail when it is a mailbox (ADR-0029) and what the profile
 * scan found in it (ADR-0023); mail and calendars are
 * otherwise read live, and memory facts keep their source message, not the account. Anything new
 * stored per account must be counted here and deleted in `removeConnection`.
 */
export async function storedItemCount(db: Database, userId: string, account: string) {
  return withUser(db, userId, async (tx) => {
    const rows = (await appAccounts(tx)).filter(
      (r) => accountLabel(r).toLowerCase() === account.trim().toLowerCase(),
    );
    const ids = rows.map((r) => r.id);
    return (
      (await accountItemCount(tx, account, ids)) +
      (await schoolMailItemCount(tx, account, ids)) +
      (await profileAccountItemCount(tx, account, ids)) +
      (await mailAlertItemCount(tx, account, ids)) +
      (rows.some((r) => MAILBOXES.has(r.toolkit)) ? await tripMailItemCount(tx) : 0)
    );
  });
}

/** Flow E7 step 3: "Removed maya@bank.com.sg. I deleted what I read from it." Once per account. */
async function confirmInChat(tx: Tx, userId: string, account: string): Promise<void> {
  const [chat] = await tx
    .select({ id: schema.conversations.id })
    .from(schema.conversations)
    .where(isNotNull(schema.conversations.userId))
    .orderBy(desc(schema.conversations.lastMessageAt))
    .limit(1);
  if (!chat) return;
  await tx
    .insert(schema.outboxMessages)
    .values({
      id: uuidv7(),
      userId,
      conversationId: chat.id,
      idempotencyKey: `removed:${account.toLowerCase()}:${uuidv7()}`,
      payload: {
        text: `Removed ${account}. I stopped reading it and deleted what I read from it.`,
      },
    })
    .onConflictDoNothing({ target: schema.outboxMessages.idempotencyKey });
}

export interface PlanView {
  id: string;
  provider: "claude" | "codex";
  planType: string | null;
  /** The person's own plan, or one a parent shares with the family. */
  own: boolean;
  shared: boolean;
  /** At its limit until then (ADR-0005); null when it isn't, or the time has passed. */
  limitedUntil: Date | null;
}

const PLAN_NAMES = { claude: "Claude", codex: "ChatGPT" } as const;
export const planName = (p: Pick<PlanView, "provider" | "planType">) =>
  `${PLAN_NAMES[p.provider]}${p.planType ? ` · ${p.planType[0]?.toUpperCase()}${p.planType.slice(1)}` : ""}`;

/** The AI plans this person's turns can run on: their own, then any shared with their family. */
export async function listPlans(db: Database, userId: string): Promise<PlanView[]> {
  const rows = await withUser(db, userId, (tx) =>
    tx.select().from(schema.aiPlans).where(eq(schema.aiPlans.status, "connected")),
  );
  return rows
    .map((p) => ({
      id: p.id,
      provider: p.provider,
      planType: p.planType,
      own: p.ownerUserId === userId,
      shared: p.sharedWithHousehold,
      limitedUntil: p.limitedUntil && p.limitedUntil.getTime() > Date.now() ? p.limitedUntil : null,
    }))
    .toSorted((a, b) => Number(b.own) - Number(a.own) || a.provider.localeCompare(b.provider));
}

/** One of the person's own plans, for Settings: connected or signed out, and which goes first. */
export interface OwnPlan {
  id: string;
  provider: "claude" | "codex";
  planType: string | null;
  status: "connecting" | "connected" | "signed_out";
  /** Otie uses this plan first: their pick, else the one connected first (ADR-0005). */
  first: boolean;
}

/** The person's own plans (not removed), in the order they were connected. */
export async function myPlans(db: Database, userId: string): Promise<OwnPlan[]> {
  const rows = await withUser(db, userId, (tx) =>
    tx
      .select()
      .from(schema.aiPlans)
      .where(and(eq(schema.aiPlans.ownerUserId, userId), ne(schema.aiPlans.status, "removed")))
      .orderBy(asc(schema.aiPlans.createdAt)),
  );
  const connected = rows.filter((p) => p.status === "connected");
  const first = connected.find((p) => p.preferred) ?? connected[0];
  return rows.map((p) => ({
    id: p.id,
    provider: p.provider,
    planType: p.planType,
    status: p.status as OwnPlan["status"],
    first: p.id === first?.id,
  }));
}

/**
 * With two plans of their own: which one Otie uses first (the other is the fallback when it's
 * signed out or at its limit). Only a connected plan of theirs can be picked.
 */
export async function setPreferredPlan(
  db: Database,
  userId: string,
  provider: "claude" | "codex",
): Promise<boolean> {
  return withUser(db, userId, async (tx) => {
    const own = and(eq(schema.aiPlans.ownerUserId, userId), ne(schema.aiPlans.status, "removed"));
    const [pick] = await tx
      .select({ id: schema.aiPlans.id })
      .from(schema.aiPlans)
      .where(
        and(own, eq(schema.aiPlans.provider, provider), eq(schema.aiPlans.status, "connected")),
      );
    if (!pick) return false;
    await tx
      .update(schema.aiPlans)
      .set({ preferred: sql`${schema.aiPlans.provider} = ${provider}::app.ai_provider` })
      .where(own);
    return true;
  });
}

/**
 * Shares (or stops sharing) one of the person's own plans with their family. Only the admin or
 * co-admin may share (ADR-0005, ADR-0021); the database trigger enforces it too.
 */
export async function setPlanSharing(
  db: Database,
  userId: string,
  planId: string,
  share: boolean,
): Promise<boolean> {
  return withUser(db, userId, async (tx) => {
    const [m] = await tx
      .select({
        householdId: schema.householdMembers.householdId,
        role: schema.householdMembers.role,
      })
      .from(schema.householdMembers)
      .where(eq(schema.householdMembers.userId, userId));
    if (share && (!m || (m.role !== "admin" && m.role !== "co_admin"))) return false;
    const r = await tx
      .update(schema.aiPlans)
      .set(
        share
          ? { sharedWithHousehold: true, householdId: m?.householdId ?? null }
          : { sharedWithHousehold: false },
      )
      .where(
        and(
          eq(schema.aiPlans.id, planId),
          eq(schema.aiPlans.ownerUserId, userId),
          eq(schema.aiPlans.status, "connected"),
        ),
      )
      .returning({ id: schema.aiPlans.id });
    return r.length > 0;
  });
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
  // Also an older connection of the same app with no address that Composio says lacks its scope:
  // it never got an address because the profile read needs that scope (staging 2026-11-09), so a
  // reconnect is how it gets fixed. Not any unlabelled stale row: an address lookup can fail on a
  // working account that later expires, and that one is another mailbox (review bot on #73).
  const unlabelled = rows.some(
    (r) => r.id !== fresh.id && r.toolkit === fresh.toolkit && r.email === null,
  );
  const live = unlabelled ? await connector.statuses(userId).catch(() => null) : null;
  const old = rows.filter(
    (r) =>
      r.id !== fresh.id &&
      r.toolkit === fresh.toolkit &&
      (r.email === fresh.email ||
        (r.email === null && live?.get(r.externalAccountId)?.missingScope === true)),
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
  return withUser(db, userId, async (tx) => {
    await lockConnections(tx, gone);
    // What the profile scan, Family Week and the School page read from the old connections now
    // belongs to the new one (ADR-0023 §9, ADR-0022, ADR-0024), so removing the account later
    // still finds it.
    await repointProfileSources(tx, gone, fresh.id);
    await repointWeekConnection(tx, gone, fresh.id);
    await repointSchoolMail(tx, gone, fresh.id);
    return deleteAppAccounts(tx, gone);
  });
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

/** The person's WhatsApp link for Connections: the last 4 digits and since when, or null. */
export async function myWhatsApp(db: Database, userId: string): Promise<WhatsAppLink | null> {
  return withUser(db, userId, (tx) => myWhatsAppLink(tx, userId));
}
