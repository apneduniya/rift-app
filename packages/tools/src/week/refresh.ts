import { addDays, localDate, toUtc, uuidv7 } from "@rift/core";
import {
  type Database,
  storeWeekAccount,
  type WeekEventInput,
  weekRefreshed,
  weekRefreshMembers,
  withSystem,
  withUser,
} from "@rift/db";
import type { AppsClient } from "../context.js";
import { type CalendarEvent, readCalendarEvents } from "../tools/apps/calendar.js";
import { CALENDAR_TOOLKITS } from "../tools/apps/shared.js";
import { paintOwnerColours } from "./colours.js";
import type { RunTool } from "./handover-sync.js";

/**
 * Refreshes one family's week (ADR-0022): every connected calendar of every member, read through
 * the same reader as `calendar_events`, stored as each account's owner. No model is involved. A
 * failed account read is recorded as a failure and keeps its last snapshot; one broken account
 * doesn't stop the rest. Runs in the toolhost, the only service that calls Composio (ADR-0019 §3).
 */
export interface RefreshResult {
  accounts: number;
  failed: number;
  changed: number;
  /**
   * Accounts skipped because their connection was removed while they were read (the job's
   * result is the log): what removal deleted stays deleted. By toolkit and connection id only.
   */
  gone?: Array<{ toolkit: string; connectionId: string }>;
  /** Owner colours written to calendars, skipped (guests) or failed (ADR-0022 as built). */
  colours?: { coloured: number; skipped: number; failed: number };
}

/** The window stored: from yesterday to nine days ahead in the family's time zone (admin's). */
export function refreshWindow(now: Date, timeZone: string): { from: Date; to: Date } {
  const today = localDate(now, timeZone);
  const at = (date: string) => toUtc(`${date}T00:00`, timeZone) ?? new Date(`${date}T00:00:00Z`);
  return { from: at(addDays(today, -1)), to: at(addDays(today, 9)) };
}

function toInput(e: CalendarEvent): WeekEventInput | null {
  if (!e.id || !e.start || !e.end) return null;
  return {
    id: e.id,
    title: e.title,
    location: e.location,
    startsAt: e.start,
    endsAt: e.end < e.start ? e.start : e.end,
    allDay: e.allDay,
  };
}

export async function refreshFamilyWeek(
  db: Database,
  apps: AppsClient,
  householdId: string,
  now: Date,
  /** Runs a tool as a member (through the policy); with it, owner colours reach the calendars. */
  run?: RunTool,
): Promise<RefreshResult> {
  const members = await withSystem(db, (tx) => weekRefreshMembers(tx, householdId));
  const zone = members[0]?.timeZone ?? "Asia/Singapore";
  const { from, to } = refreshWindow(now, zone);
  const result: RefreshResult = { accounts: 0, failed: 0, changed: 0 };
  for (const member of members) {
    let accounts;
    try {
      accounts = await apps.accounts(member.userId, CALENDAR_TOOLKITS);
    } catch {
      continue; // their accounts couldn't be listed: their sources keep their last snapshots
    }
    await Promise.all(
      accounts.map(async (account) => {
        result.accounts += 1;
        const read = await readCalendarEvents(apps, member.userId, account, from, to, zone).catch(
          () => ({ ok: false as const, error: "request failed" }),
        );
        const events = read.ok ? read.events.flatMap((e) => toInput(e) ?? []) : [];
        if (!read.ok) result.failed += 1;
        const changed = await withUser(db, member.userId, (tx) =>
          storeWeekAccount(tx, {
            toolkit: account.toolkit,
            account: account.label,
            connectionId: account.id ?? null,
            from,
            to,
            ok: read.ok,
            events,
          }),
        );
        if (changed === null) {
          result.gone = [
            ...(result.gone ?? []),
            { toolkit: account.toolkit, connectionId: account.id ?? "" },
          ];
          return;
        }
        result.changed += changed;
      }),
    );
  }
  await withSystem(db, (tx) => weekRefreshed(tx, householdId));
  // After the refresh is recorded: colour writes are slower (a few app calls each) and never hold
  // the page's freshness back. Each is marked as it goes, so a cut-off run loses nothing.
  if (run) {
    result.colours = await paintOwnerColours(db, run, householdId, uuidv7()).catch(() => ({
      coloured: 0,
      skipped: 0,
      failed: 0,
    }));
  }
  return result;
}
