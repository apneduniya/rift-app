import { DBOS } from "@dbos-inc/dbos-sdk";
import { uuidv7 } from "@rift/core";
import {
  claimProfileScans,
  clearScanQuotes,
  scanSourceQuotes,
  schema,
  setSourceQuote,
  withSystem,
  withUser,
} from "@rift/db";
import type { ScanDigest } from "@rift/tools";
import { and, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { buildProfilePrompt } from "./profile-prompt.js";
import { checkQuotes } from "./profile-quotes.js";
import { callBox, cfg, type OpenedTurn } from "./turn.js";
import { runJob } from "./week-sweep.js";

/**
 * The profile scan (ADR-0023, MVP scope Flow A step 5). The portal queues a scan when the person
 * finishes the accounts step; this sweep starts it once they have their own AI plan. One step
 * reads their mail and calendars through the toolhost (no model), builds the fenced prompt and
 * runs one box turn on their own plan whose only tool is `profile_report`. The content lives in
 * that step's memory only: what DBOS checkpoints is the outcome, never the mail.
 */
const BATCH = 5;
/** A queued scan waiting for a plan is offered again after this long. */
const CLAIM_LAPSE_SECONDS = 60;
const READ_TIMEOUT_MS = 6 * 60_000;
export const PROFILE_TOOLS = ["mcp__rift__profile_report"] as const;

async function profileScanSweepImpl(_scheduledAt: Date): Promise<void> {
  const claimed = await DBOS.runStep(
    () => withSystem(cfg().db, (tx) => claimProfileScans(tx, BATCH, CLAIM_LAPSE_SECONDS)),
    { name: "claimProfileScans" },
  );
  for (const s of claimed) {
    // One workflow per claim: a scan left queued (no plan yet) is tried again on a later claim.
    await DBOS.startWorkflow(profileScanRun, {
      workflowID: `profile-scan:${s.id}:${s.claimedAt.getTime()}`,
    })(s.id, s.userId);
  }
}
export const profileScanSweep = DBOS.registerWorkflow(profileScanSweepImpl, {
  name: "profileScanSweep",
});

interface Prepared {
  turn: OpenedTurn;
  userName: string | null;
}

/** The scan's turn, on the person's own plan; null leaves it queued (no plan or chat yet). */
export async function prepareScan(scanId: string, userId: string): Promise<Prepared | null> {
  const { db, devProvider } = cfg();
  return withUser(db, userId, async (tx) => {
    const S = schema.profileScans;
    const [scan] = await tx
      .select()
      .from(S)
      .where(and(eq(S.id, scanId), eq(S.status, "queued")));
    if (!scan) return null;
    const [plan] = await tx
      .select({ provider: schema.aiPlans.provider })
      .from(schema.aiPlans)
      .where(and(eq(schema.aiPlans.ownerUserId, userId), eq(schema.aiPlans.status, "connected")))
      .limit(1);
    // Their own plan only: a plan a parent shares would put this person's mail in the parent's
    // sign-in (ADR-0023). Zero Otie tokens: no plan, no scan (ADR-0005).
    const provider = plan?.provider ?? devProvider;
    if (!provider) return null;
    const [conversation] = await tx
      .select({ id: schema.conversations.id })
      .from(schema.conversations)
      .where(isNotNull(schema.conversations.userId))
      .orderBy(desc(schema.conversations.lastMessageAt))
      .limit(1);
    if (!conversation) return null;
    const [user] = await tx
      .select({ displayName: schema.users.displayName })
      .from(schema.users)
      .where(eq(schema.users.id, userId));
    const turnId = uuidv7();
    await tx.insert(schema.turns).values({
      id: turnId,
      userId,
      conversationId: conversation.id,
      provider,
      status: "dispatched",
    });
    // Out of the queue now: the sweep never starts it twice; the read moves it on from here.
    await tx.update(S).set({ turnId, status: "reading" }).where(eq(S.id, scanId));
    return {
      userName: user?.displayName ?? null,
      turn: {
        turnId,
        conversationId: conversation.id,
        scope: { kind: "private" },
        scopeKey: "profile-scan",
        provider,
        resumeId: null,
        prompt: "",
        // Mail and calendar content is in the prompt.
        tainted: true,
        run: { kind: "profile_scan", scanId },
        allowedTools: PROFILE_TOOLS,
        ownPlanOnly: true,
        // A long job with a big prompt (ADR-0016 dynamic sizing).
        box: { work: "long_job", needs: "standard" },
      },
    };
  });
}

export interface ScanOutcome {
  status: "success" | "error" | "interrupted" | "skipped" | "empty";
  errorCode?: string;
}

/** Fetches the digest from the toolhost (the only service that calls Composio). */
export type ReadSources = (userId: string, scanId: string) => Promise<ScanDigest | null>;

const readViaToolhost: ReadSources = async (userId, scanId) => {
  // 90 days of several accounts is a few dozen sequential app calls: allow minutes, not seconds.
  const r = (await runJob(
    { job: "profile_scan_read", userId, scanId },
    undefined,
    READ_TIMEOUT_MS,
  )) as {
    digest?: ScanDigest | null;
  };
  return r.digest ?? null;
};

/**
 * Read, prompt and box turn in one step, so the mail never reaches a checkpoint. A replay finds
 * the scan past `reading` (the read returns null) or the turn already running (`callBox` reports
 * `interrupted`), so neither the read nor the model call happens twice.
 */
export async function readAndExtract(
  scanId: string,
  userId: string,
  p: Prepared,
  read: ReadSources = readViaToolhost,
): Promise<ScanOutcome> {
  let digest: ScanDigest | null;
  try {
    digest = await read(userId, scanId);
  } catch {
    return { status: "error", errorCode: "read_failed" };
  }
  if (!digest) return { status: "skipped" };
  if (digest.mails.length === 0 && digest.events.length === 0) {
    // Nothing to read: finish without a model call.
    await withUser(cfg().db, userId, (tx) =>
      tx
        .update(schema.profileScans)
        .set({ status: "ready", finishedAt: new Date(), refs: null })
        .where(eq(schema.profileScans.id, scanId)),
    );
    return { status: "empty" };
  }
  const prompt = buildProfilePrompt({ userName: p.userName, now: new Date(), digest });
  const outcome = await callBox(userId, { ...p.turn, prompt });
  // Still in this step, with the previews in memory: check the reported quotes, then show it.
  await settleReport(scanId, userId, p.turn.turnId, digest);
  return {
    status: outcome.status,
    ...(outcome.errorCode ? { errorCode: outcome.errorCode } : {}),
  };
}

/** A scan whose model has reported (`extracting`, index cleared) and whose quotes wait for a check. */
const reported = (scanId: string, turnId: string) => {
  const S = schema.profileScans;
  return and(eq(S.id, scanId), eq(S.turnId, turnId), eq(S.status, "extracting"), isNull(S.refs));
};

/**
 * Once `profile_report` has stored the items: keeps each quote only where the cited source's own
 * text contains it (ADR-0023 §5), then marks the scan ready. The previews are used here and
 * dropped with the step; nothing of them is stored. No report: nothing to do.
 */
export async function settleReport(
  scanId: string,
  userId: string,
  turnId: string,
  digest: ScanDigest,
): Promise<boolean> {
  return withUser(cfg().db, userId, async (tx) => {
    const [scan] = await tx
      .select({ id: schema.profileScans.id })
      .from(schema.profileScans)
      .where(reported(scanId, turnId))
      .for("update");
    if (!scan) return false;
    for (const c of checkQuotes(await scanSourceQuotes(tx, scanId), digest))
      await setSourceQuote(tx, c.source, c.quote);
    await tx
      .update(schema.profileScans)
      .set({ status: "ready", finishedAt: new Date() })
      .where(eq(schema.profileScans.id, scanId));
    return true;
  });
}

/** Why a scan that didn't finish failed, as a short code for the page and the logs. */
function failure(outcome: ScanOutcome): string {
  if (outcome.status === "success") return "no_report";
  if (outcome.status === "skipped") return "interrupted";
  return outcome.errorCode ?? outcome.status;
}

/**
 * Closes the turn, and fails a scan still reading or extracting (the model didn't report, the
 * box or the read failed, or a restart cut it off), so the page can offer to scan again.
 */
export async function finishScan(
  scanId: string,
  userId: string,
  turnId: string,
  outcome: ScanOutcome,
): Promise<void> {
  await withUser(cfg().db, userId, async (tx) => {
    const turnStatus =
      outcome.status === "success" || outcome.status === "empty"
        ? "completed"
        : outcome.status === "interrupted" || outcome.status === "skipped"
          ? "interrupted"
          : "failed";
    await tx
      .update(schema.turns)
      .set({ status: turnStatus, outcome: { ...outcome } })
      .where(eq(schema.turns.id, turnId));
    const S = schema.profileScans;
    // Reported but never checked (a restart lost the previews): its items stand, its quotes go.
    const unchecked = await tx
      .update(S)
      .set({ status: "ready", finishedAt: new Date() })
      .where(reported(scanId, turnId))
      .returning({ id: S.id });
    if (unchecked.length > 0) await clearScanQuotes(tx, scanId);
    await tx
      .update(S)
      .set({ status: "failed", finishedAt: new Date(), refs: null, error: failure(outcome) })
      .where(
        and(eq(S.id, scanId), eq(S.turnId, turnId), inArray(S.status, ["reading", "extracting"])),
      );
  });
}

async function profileScanRunImpl(scanId: string, userId: string): Promise<void> {
  const prepared = await DBOS.runStep(() => prepareScan(scanId, userId), { name: "prepare" });
  if (!prepared) return; // stays queued until a plan is connected (or the scan is a week old)
  const outcome = await DBOS.runStep(() => readAndExtract(scanId, userId, prepared), {
    name: "readAndExtract",
  });
  await DBOS.runStep(() => finishScan(scanId, userId, prepared.turn.turnId, outcome), {
    name: "finish",
  });
}
export const profileScanRun = DBOS.registerWorkflow(profileScanRunImpl, { name: "profileScanRun" });
