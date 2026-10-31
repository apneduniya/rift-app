import { toLocalIso } from "@rift/core";
import {
  beginHandoverSync,
  type Database,
  handoverSynced,
  type HandoverSyncInfo,
  handoverSyncInfo,
  withSystem,
} from "@rift/db";
import type { AppAccount, AppsClient, ToolResult } from "../context.js";
import { HANDOVER_SOURCE } from "../tools/apps/calendar-write.js";
import { dataOf } from "../tools/apps/shared.js";
import { CALENDAR_TOOLKITS } from "../tools/apps/shared.js";
import type { Covered } from "../approvals.js";
import type { TurnClaims } from "../turn-token.js";

/**
 * Writes an accepted handover through to the calendars (ADR-0022): the event is added to the new
 * owner's calendar, then removed from the old one, each through `callTool` as that person in
 * their own private chat, so the action policy decides as it would for a chat turn: adding to
 * your own calendar is done. Removing an event asks its owner on a card, unless the calendar's
 * owner already said yes to exactly this removal (Adarsh 2026-10-18), so it runs as `covered`
 * (see `runCovered`): they asked for the handover (their yes to the ask), or someone asked to
 * take it and they answered "Give it" (their answer, recorded as an approval). No model is
 * involved.
 */
export type RunTool = (
  claims: TurnClaims,
  tool: string,
  args: unknown,
  covered?: Covered,
) => Promise<ToolResult>;

export type SyncOutcome = "moved" | "no_calendar" | "failed" | "already_started";

const claimsFor = (userId: string, conversationId: string, turnId: string): TurnClaims => ({
  userId,
  turnId,
  conversationId,
  scope: { kind: "private" },
  tainted: false,
  run: { kind: "interactive" },
});

/**
 * The removal the calendar owner's own yes covered, if any. Two disjoint cases, each needing the
 * event to be still exactly the one captured with that yes:
 * - a give: the asker is the calendar's owner, and their approval of the ask covers it;
 * - "I'll take it": the owner who answered "Give it" is the calendar's owner (not the asker), and
 *   their recorded answer (`answerApprovalId`) covers it.
 * Anyone else's yes (a parent handing over an event on someone else's calendar) covers nothing.
 */
function coveredRemoval(info: HandoverSyncInfo, handoverId: string): Covered | undefined {
  const r = info.remove;
  if (!r) return undefined;
  if (
    r.userId !== info.sourceUserId ||
    r.toolkit !== info.toolkit ||
    r.account !== info.account ||
    r.externalId !== info.externalId
  )
    return undefined;
  const byAsker = info.askedBy === info.sourceUserId;
  const source = byAsker
    ? info.approvalId && { approvalId: info.approvalId, approvedTool: "family_week_ask_handover" }
    : info.answerApprovalId && {
        approvalId: info.answerApprovalId,
        approvedTool: "family_week_answer_handover",
      };
  if (!source) return undefined;
  return {
    ...source,
    key: `handover-remove:${handoverId}`,
    expect: { event_id: info.externalId, account: info.account },
  };
}

/** The new owner's calendar for it: one shared with the family, the same app first. */
function pickAccount(accounts: readonly AppAccount[], toolkit: string): AppAccount | undefined {
  const rank = (a: AppAccount) =>
    (a.sharing === "family_items" ? 0 : 2) + (a.toolkit === toolkit ? 0 : 1);
  return accounts.toSorted((a, b) => rank(a) - rank(b))[0];
}

export async function syncHandover(
  deps: { db: Database; apps: AppsClient; run: RunTool },
  handoverId: string,
): Promise<SyncOutcome> {
  const { db, apps, run } = deps;
  const done = (ok: boolean, moved?: { toolkit: string; account: string; externalId: string }) =>
    withSystem(db, (tx) => handoverSynced(tx, { handoverId, ok, ...(moved ? { moved } : {}) }));

  // At most once: a retry or a second job finds it started and does nothing.
  if (!(await withSystem(db, (tx) => beginHandoverSync(tx, handoverId)))) return "already_started";
  const info = await withSystem(db, (tx) => handoverSyncInfo(tx, handoverId));
  if (!info?.newConversationId || !info.title) {
    await done(false);
    return "failed";
  }
  const accounts = await apps.accounts(info.newUserId, CALENDAR_TOOLKITS).catch(() => []);
  const target = pickAccount(accounts, info.toolkit);
  if (!target) {
    await done(false);
    return "no_calendar";
  }
  const local = (d: Date) => toLocalIso(d, info.newTimeZone).slice(0, 16);
  const when = info.allDay
    ? { date: toLocalIso(info.startsAt, info.newTimeZone).slice(0, 10) }
    : { start: local(info.startsAt), end: local(info.endsAt) };
  const added = await run(
    claimsFor(info.newUserId, info.newConversationId, handoverId),
    "calendar_add_event",
    {
      title: info.title,
      ...when,
      ...(info.location ? { location: info.location } : {}),
      account: target.label,
      source: HANDOVER_SOURCE,
    },
  );
  const id = added.ok ? dataOf(added.data)["id"] : null;
  if (typeof id !== "string") {
    await done(false);
    return "failed";
  }
  // The old copy: removed as its owner. The item already follows the new event, so whatever
  // happens here can't make a second one.
  await done(true, { toolkit: target.toolkit, account: target.label, externalId: id });
  if (info.oldConversationId)
    await run(
      claimsFor(info.sourceUserId, info.oldConversationId, handoverId),
      "calendar_delete_event",
      { event_id: info.externalId, account: info.account },
      coveredRemoval(info, handoverId),
    );
  return "moved";
}
