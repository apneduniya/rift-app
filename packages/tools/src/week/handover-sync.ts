import { toLocalIso } from "@rift/core";
import {
  beginHandoverSync,
  type Database,
  handoverSynced,
  handoverSyncInfo,
  withSystem,
} from "@rift/db";
import type { AppAccount, AppsClient, ToolResult } from "../context.js";
import { dataOf } from "../tools/apps/shared.js";
import { CALENDAR_TOOLKITS } from "../tools/apps/shared.js";
import type { TurnClaims } from "../turn-token.js";

/**
 * Writes an accepted handover through to the calendars (ADR-0022): the event is added to the new
 * owner's calendar, then removed from the old one, each through `callTool` as that person in
 * their own private chat, so the action policy decides as it would for a chat turn: adding to
 * your own calendar is done; removing an event asks its owner on a card. No model is involved.
 */
export type RunTool = (claims: TurnClaims, tool: string, args: unknown) => Promise<ToolResult>;

export type SyncOutcome = "moved" | "no_calendar" | "failed" | "already_started";

const claimsFor = (userId: string, conversationId: string, turnId: string): TurnClaims => ({
  userId,
  turnId,
  conversationId,
  scope: { kind: "private" },
  tainted: false,
  run: { kind: "interactive" },
});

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
      source: "a handover",
    },
  );
  const id = added.ok ? dataOf(added.data)["id"] : null;
  if (typeof id !== "string") {
    await done(false);
    return "failed";
  }
  // The old copy: removed as its owner, who approves on a card in their own chat (deleting an
  // event always asks first). The item already follows the new event, so whatever happens here
  // can't make a second one.
  await done(true, { toolkit: target.toolkit, account: target.label, externalId: id });
  if (info.oldConversationId)
    await run(
      claimsFor(info.sourceUserId, info.oldConversationId, handoverId),
      "calendar_delete_event",
      {
        event_id: info.externalId,
        account: info.account,
      },
    );
  return "moved";
}
