import { kindFromText } from "@rift/core";
import { type KeyProvider, openSchoolFeedUrl } from "@rift/crypto";
import {
  type Database,
  type SchoolItemInput,
  schoolRefreshed,
  schoolRefreshFeeds,
  storeSchoolFeed,
  withSystem,
} from "@rift/db";
import { type FetchFeedOptions, fetchFeed } from "./fetch.js";
import { type IcsEvent, parseIcs } from "./ics.js";

/**
 * Reads a family's school calendar links (ADR-0024): each link is opened with the key, fetched
 * through the SSRF guard, parsed and stored. No model, no app connector. A link that fails keeps
 * its last items (shown as not updated); one broken link doesn't stop the rest.
 */
export interface SchoolRefreshResult {
  feeds: number;
  failed: number;
  changed: number;
}

const DAY = 86_400_000;
/** From a week ago (late work still shows) to four months ahead (a term's tests). */
export const schoolWindow = (now: Date) => ({
  from: new Date(now.getTime() - 7 * DAY),
  to: new Date(now.getTime() + 120 * DAY),
});

/** A calendar entry as a School item: its kind from its title; future work is "due". */
export function toSchoolItem(feedId: string, e: IcsEvent, now: Date): SchoolItemInput {
  const kind = kindFromText(e.title, e.categories);
  const due = kind === "assignment" || kind === "form";
  // Deadlines in school calendars are often the end of an all-day block or a zero-length event.
  const at = e.allDay || !due ? e.start : e.end;
  return {
    externalId: `${feedId}|${e.externalId}`,
    kind,
    title: e.title,
    dueAt: at,
    allDay: e.allDay,
    status: due && at >= now ? "due" : null,
  };
}

export async function refreshSchoolFeeds(
  db: Database,
  keys: KeyProvider,
  householdId: string,
  now: Date,
  fetchOptions: FetchFeedOptions = {},
): Promise<SchoolRefreshResult> {
  const feeds = await withSystem(db, (tx) => schoolRefreshFeeds(tx, householdId));
  const result: SchoolRefreshResult = { feeds: feeds.length, failed: 0, changed: 0 };
  const window = schoolWindow(now);
  for (const feed of feeds) {
    let outcome: { ok: true; items: SchoolItemInput[] } | { ok: false; error: string };
    try {
      const url = await openSchoolFeedUrl(
        keys,
        { id: feed.id, householdId, childMemberId: feed.childMemberId },
        feed.envelope,
      );
      const got = await fetchFeed(url, fetchOptions);
      if (!got.ok) outcome = { ok: false, error: got.reason };
      else {
        try {
          const events = parseIcs(got.text, window, feed.timeZone);
          outcome = { ok: true, items: events.map((e) => toSchoolItem(feed.id, e, now)) };
        } catch {
          outcome = { ok: false, error: "parse" };
        }
      }
    } catch {
      outcome = { ok: false, error: "key" };
    }
    if (!outcome.ok) result.failed += 1;
    result.changed += await withSystem(db, (tx) =>
      storeSchoolFeed(tx, {
        feedId: feed.id,
        ok: outcome.ok,
        items: outcome.ok ? outcome.items : [],
        ...(outcome.ok ? {} : { error: outcome.error }),
      }),
    );
  }
  await withSystem(db, (tx) => schoolRefreshed(tx, householdId));
  return result;
}
