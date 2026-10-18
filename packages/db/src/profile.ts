import { and, desc, eq, inArray, isNull, or, type SQL, sql } from "drizzle-orm";
import type { Tx } from "./dal.js";
import { profileCandidates, profileCandidateSources, profileScans } from "./schema/index.js";

/**
 * The profile scan's data (ADR-0023). Everything is the current user's own (owner-only RLS):
 * call inside `withUser`. The worker's sweep is the one system path (`claimProfileScans`).
 */
export type ProfileScanRow = typeof profileScans.$inferSelect;
export type ProfileCandidateRow = typeof profileCandidates.$inferSelect;

/** A source the model may cite, by its ref ("m12", "e3"): ids only, never content. */
export interface ProfileRef {
  /** The account's label when it was read: its address, or a stand-in until that is known. */
  account: string;
  /** The connection (`connected_accounts.id`) it was read from, when known. */
  accountId?: string | null;
  type: "mail" | "event";
  id: string;
  /** ISO date-time it was sent or starts, when known. */
  at: string | null;
}

/** Scans are open while queued, reading or extracting. */
export const OPEN_SCAN = ["queued", "reading", "extracting"] as const;

/** System: claims queued scans for the sweep (see migration 0058). */
export async function claimProfileScans(
  tx: Tx,
  limit: number,
  lapseSeconds: number,
): Promise<Array<{ id: string; userId: string; claimedAt: Date }>> {
  const r = await tx.execute(
    sql`select * from app_private.profile_scans_claim(${limit}, make_interval(secs => ${lapseSeconds}))`,
  );
  return r.rows.map((row) => ({
    id: row["id"] as string,
    userId: row["user_id"] as string,
    claimedAt: new Date(row["claimed_at"] as string),
  }));
}

/** The person's latest scan, or null. */
export async function latestProfileScan(tx: Tx): Promise<ProfileScanRow | null> {
  const [row] = await tx.select().from(profileScans).orderBy(desc(profileScans.createdAt)).limit(1);
  return row ?? null;
}

/**
 * Queues a scan of the current user's own accounts, unless one is open. With `again`, a finished
 * scan is followed by a new one; without, an existing scan is kept (one scan at sign-up).
 */
export async function queueProfileScan(
  tx: Tx,
  input: { id: string; userId: string; again?: boolean },
): Promise<string> {
  const latest = await latestProfileScan(tx);
  if (latest && (OPEN_SCAN as readonly string[]).includes(latest.status)) return latest.id;
  if (latest && !input.again) return latest.id;
  await tx
    .insert(profileScans)
    .values({ id: input.id, userId: input.userId })
    .onConflictDoNothing();
  const now = await latestProfileScan(tx);
  return now?.id ?? input.id;
}

export interface ProfileItemInput {
  id: string;
  kind: ProfileCandidateRow["kind"];
  key: string;
  details: unknown;
  sources: Array<ProfileRef & { quote: string | null }>;
}

/**
 * Stores the model's report for a scan: one candidate per key (a repeated key merges its
 * sources), status `proposed`. Returns how many candidates there are.
 */
export async function storeProfileItems(
  tx: Tx,
  input: { userId: string; scanId: string; items: ProfileItemInput[] },
): Promise<number> {
  for (const item of input.items) {
    const [row] = await tx
      .insert(profileCandidates)
      .values({
        id: item.id,
        userId: input.userId,
        scanId: input.scanId,
        kind: item.kind,
        key: item.key,
        details: item.details,
      })
      .onConflictDoUpdate({
        target: [profileCandidates.scanId, profileCandidates.key],
        set: { updatedAt: sql`now()` },
      })
      .returning({ id: profileCandidates.id });
    if (!row) continue;
    if (item.sources.length === 0) continue;
    await tx
      .insert(profileCandidateSources)
      .values(
        item.sources.map((s) => ({
          candidateId: row.id,
          userId: input.userId,
          account: s.account.toLowerCase(),
          connectedAccountId: s.accountId ?? null,
          sourceType: s.type,
          sourceId: s.id,
          observedAt: s.at ? new Date(s.at) : null,
          quote: s.quote,
        })),
      )
      .onConflictDoNothing();
  }
  const [n] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(profileCandidates)
    .where(eq(profileCandidates.scanId, input.scanId));
  return n?.n ?? 0;
}

export interface ProfileSourceQuote {
  candidateId: string;
  account: string;
  sourceType: string;
  sourceId: string;
  quote: string | null;
}

/** Every source of a scan's candidates, with its quote (the worker's quote check). */
export async function scanSourceQuotes(tx: Tx, scanId: string): Promise<ProfileSourceQuote[]> {
  const S = profileCandidateSources;
  return tx
    .select({
      candidateId: S.candidateId,
      account: S.account,
      sourceType: S.sourceType,
      sourceId: S.sourceId,
      quote: S.quote,
    })
    .from(S)
    .innerJoin(profileCandidates, eq(profileCandidates.id, S.candidateId))
    .where(eq(profileCandidates.scanId, scanId));
}

/** Sets (or, with null, drops) one source's quote. */
export async function setSourceQuote(
  tx: Tx,
  source: Pick<ProfileSourceQuote, "candidateId" | "sourceType" | "sourceId">,
  quote: string | null,
): Promise<void> {
  const S = profileCandidateSources;
  await tx
    .update(S)
    .set({ quote })
    .where(
      and(
        eq(S.candidateId, source.candidateId),
        eq(S.sourceType, source.sourceType),
        eq(S.sourceId, source.sourceId),
      ),
    );
}

/** Drops every quote of a scan: what's left when they can no longer be checked. */
export async function clearScanQuotes(tx: Tx, scanId: string): Promise<void> {
  const S = profileCandidateSources;
  await tx
    .update(S)
    .set({ quote: null })
    .where(
      and(
        sql`${S.quote} is not null`,
        inArray(
          S.candidateId,
          tx
            .select({ id: profileCandidates.id })
            .from(profileCandidates)
            .where(eq(profileCandidates.scanId, scanId)),
        ),
      ),
    );
}

export interface ProfileCandidateView {
  id: string;
  kind: ProfileCandidateRow["kind"];
  details: unknown;
  status: ProfileCandidateRow["status"];
  savedAt: Date | null;
  memberId: string | null;
  mails: number;
  events: number;
  quote: string | null;
}

/** A scan's candidates with their source counts (distinct mails and events) and one quote. */
export async function profileCandidateViews(
  tx: Tx,
  scanId: string,
): Promise<ProfileCandidateView[]> {
  const C = profileCandidates;
  const S = profileCandidateSources;
  const rows = await tx
    .select({
      id: C.id,
      kind: C.kind,
      details: C.details,
      status: C.status,
      savedAt: C.savedAt,
      memberId: C.memberId,
      mails: sql<number>`count(${S.sourceId}) filter (where ${S.sourceType} = 'mail')::int`,
      events: sql<number>`count(${S.sourceId}) filter (where ${S.sourceType} = 'event')::int`,
      quote: sql<string | null>`max(${S.quote})`,
    })
    .from(C)
    .leftJoin(S, eq(S.candidateId, C.id))
    .where(eq(C.scanId, scanId))
    .groupBy(C.id)
    .orderBy(C.createdAt);
  return rows;
}

/** The first source of a candidate with a quote: the evidence a memory fact keeps. */
export async function candidateEvidence(
  tx: Tx,
  candidateId: string,
): Promise<{ type: "mail" | "event"; id: string; at: Date | null; quote: string } | null> {
  const S = profileCandidateSources;
  const [row] = await tx
    .select()
    .from(S)
    .where(and(eq(S.candidateId, candidateId), sql`${S.quote} is not null`))
    .limit(1);
  return row?.quote
    ? {
        type: row.sourceType === "event" ? "event" : "mail",
        id: row.sourceId,
        at: row.observedAt,
        quote: row.quote,
      }
    : null;
}

/** Confirm, edit (new validated details, confirmed) or remove one of the user's candidates. */
export async function updateProfileCandidate(
  tx: Tx,
  id: string,
  change: { status: ProfileCandidateRow["status"]; details?: unknown },
): Promise<boolean> {
  const r = await tx
    .update(profileCandidates)
    .set({ status: change.status, ...(change.details ? { details: change.details } : {}) })
    .where(and(eq(profileCandidates.id, id), sql`${profileCandidates.savedAt} is null`))
    .returning({ id: profileCandidates.id });
  return r.length > 0;
}

/**
 * Sources of one account: those read from its connections (by id, so a label filled in after
 * the scan doesn't matter), and those with no connection id (older rows) by its address.
 */
function accountSources(account: string, connectionIds: readonly string[]): SQL {
  const S = profileCandidateSources;
  const byAddress = and(isNull(S.connectedAccountId), eq(S.account, account.trim().toLowerCase()));
  return (
    connectionIds.length > 0
      ? or(inArray(S.connectedAccountId, [...connectionIds]), byAddress)
      : byAddress
  ) as SQL;
}

/**
 * Removing an account (flow E7): deletes every source read from these connections (and, for
 * rows without one, from that address) and the candidates left with none. Call before deleting
 * the connection rows. Returns how many candidates went.
 */
export async function forgetProfileAccount(
  tx: Tx,
  account: string,
  connectionIds: readonly string[] = [],
): Promise<number> {
  const S = profileCandidateSources;
  const touched = await tx
    .delete(S)
    .where(accountSources(account, connectionIds))
    .returning({ candidateId: S.candidateId });
  const ids = [...new Set(touched.map((t) => t.candidateId))];
  if (ids.length === 0) return 0;
  const gone = await tx
    .delete(profileCandidates)
    .where(
      and(
        inArray(profileCandidates.id, ids),
        sql`not exists (select 1 from app.profile_candidate_sources s where s.candidate_id = ${profileCandidates.id})`,
      ),
    )
    .returning({ id: profileCandidates.id });
  return gone.length;
}

/** How many candidates have a source from this account (the remove confirm screen). */
export async function profileAccountItemCount(
  tx: Tx,
  account: string,
  connectionIds: readonly string[] = [],
): Promise<number> {
  const S = profileCandidateSources;
  const [row] = await tx
    .select({ n: sql<number>`count(distinct ${S.candidateId})::int` })
    .from(S)
    .where(accountSources(account, connectionIds));
  return row?.n ?? 0;
}

/**
 * A reconnect replaces older connections with a new one for the same address and app: their
 * profile sources move to it, so removing the account later still finds them. Call before
 * deleting the old rows.
 */
export async function repointProfileSources(
  tx: Tx,
  fromIds: readonly string[],
  toId: string,
): Promise<void> {
  if (fromIds.length === 0) return;
  const S = profileCandidateSources;
  await tx
    .update(S)
    .set({ connectedAccountId: toId })
    .where(inArray(S.connectedAccountId, [...fromIds]));
}
