import "server-only";
import { type Database, schema, withUser } from "@rift/db";
import { and, desc, eq, gt, gte, lt } from "drizzle-orm";

/**
 * Home and Approvals data (MVP scope Part 6 C): the person's own approval cards, what Otie did for
 * them, and today's items. Read under the person's RLS; nothing here acts.
 */
export const UNDO_WINDOW_MS = 24 * 3_600_000;

/** The person's IANA time zone, for showing times (stored UTC, converted at the edge). */
export async function userTimeZone(db: Database, userId: string): Promise<string> {
  const [u] = await withUser(db, userId, (tx) =>
    tx
      .select({ timeZone: schema.users.timeZone })
      .from(schema.users)
      .where(eq(schema.users.id, userId)),
  );
  return u?.timeZone ?? "Asia/Singapore";
}

export type ApprovalState = "pending" | "approved" | "declined" | "expired" | "executed" | "failed";

export interface ApprovalView {
  id: string;
  /** Exactly what will happen, as the card in chat shows it (rendered by code, ADR-0010 §4). */
  card: string;
  capability: string;
  state: ApprovalState;
  createdAt: Date;
  expiresAt: Date;
  decidedAt: Date | null;
  decidedVia: "card" | "chat" | "portal" | "routine" | null;
}

interface CardPreview {
  card?: unknown;
}

function view(r: typeof schema.approvalRequests.$inferSelect, now: Date): ApprovalView {
  const card = (r.preview as CardPreview).card;
  return {
    id: r.id,
    card: typeof card === "string" ? card : "",
    capability: r.capability,
    // A card nobody answered in time shows as expired, whatever its stored state.
    state: r.state === "pending" && r.expiresAt <= now ? "expired" : r.state,
    createdAt: r.createdAt,
    expiresAt: r.expiresAt,
    decidedAt: r.decidedAt,
    decidedVia: r.decidedVia,
  };
}

/** Cards waiting for this person's yes (newest first), and the last 20 answered or expired. */
export async function listApprovals(
  db: Database,
  userId: string,
  now: Date,
): Promise<{ pending: ApprovalView[]; history: ApprovalView[] }> {
  const rows = await withUser(db, userId, (tx) =>
    tx
      .select()
      .from(schema.approvalRequests)
      .where(eq(schema.approvalRequests.userId, userId))
      .orderBy(desc(schema.approvalRequests.createdAt))
      .limit(60),
  );
  const all = rows.map((r) => view(r, now));
  return {
    pending: all.filter((a) => a.state === "pending"),
    history: all.filter((a) => a.state !== "pending").slice(0, 20),
  };
}

export interface ActionView {
  id: string;
  summary: string;
  status: "started" | "succeeded" | "failed";
  at: Date;
  /** Approved on a card (sent mail, invites) rather than done on its own. */
  approved: boolean;
  undoable: boolean;
  undone: boolean;
  /** A message that went to other people (mail, Teams): it can't be taken back. */
  sent: boolean;
}

const SENDS = new Set(["mail_send", "teams_send_message"]);

/** What Otie did for this person in the last 7 days, newest first. */
export async function recentActions(
  db: Database,
  userId: string,
  now: Date,
): Promise<ActionView[]> {
  const AE = schema.actionExecutions;
  const rows = await withUser(db, userId, (tx) =>
    tx
      .select()
      .from(AE)
      .where(and(eq(AE.userId, userId), gt(AE.createdAt, new Date(now.getTime() - 7 * 86_400_000))))
      .orderBy(desc(AE.createdAt))
      .limit(20),
  );
  return rows.map((r) => ({
    id: r.id,
    summary: r.summary ?? fallbackSummary(r.tool),
    status: r.status,
    at: r.createdAt,
    approved: r.approvalId !== null,
    undone: r.undoneAt !== null,
    sent: SENDS.has(r.tool),
    undoable:
      r.undo !== null &&
      r.status === "succeeded" &&
      r.undoneAt === null &&
      now.getTime() - r.createdAt.getTime() < UNDO_WINDOW_MS,
  }));
}

const FALLBACK: Record<string, string> = {
  mail_send: "Sent an email",
  calendar_add_event: "Added an event",
  calendar_move_event: "Moved an event",
  calendar_delete_event: "Removed an event",
  teams_send_message: "Posted in Teams",
};
const fallbackSummary = (tool: string) => FALLBACK[tool] ?? "Did something you asked for";

export interface TodayItem {
  at: Date;
  text: string;
  kind: "reminder" | "routine";
}

/**
 * Today for this person, from what Otie stores: their reminders and the routines due today. The
 * calendar itself isn't stored yet (live pages read it), so events come from /p/week.
 */
export async function todayItems(
  db: Database,
  userId: string,
  timeZone: string,
  now: Date,
): Promise<TodayItem[]> {
  const { start, end } = localDay(now, timeZone);
  return withUser(db, userId, async (tx) => {
    const R = schema.reminders;
    const reminders = await tx
      .select({ at: R.dueAt, text: R.text })
      .from(R)
      .where(
        and(eq(R.userId, userId), eq(R.status, "scheduled"), gte(R.dueAt, start), lt(R.dueAt, end)),
      )
      .orderBy(R.dueAt)
      .limit(20);
    const RT = schema.routines;
    const routines = await tx
      .select({ at: RT.nextRunAt, text: RT.name })
      .from(RT)
      .where(
        and(
          eq(RT.userId, userId),
          eq(RT.status, "active"),
          gte(RT.nextRunAt, start),
          lt(RT.nextRunAt, end),
        ),
      )
      .limit(10);
    return [
      ...reminders.map((r) => ({ at: r.at, text: r.text, kind: "reminder" as const })),
      ...routines.flatMap((r) =>
        r.at ? [{ at: r.at, text: r.text, kind: "routine" as const }] : [],
      ),
    ].toSorted((a, b) => a.at.getTime() - b.at.getTime());
  });
}

/** The person's local day around `now`, as UTC instants (DST-safe: from the zone's offset). */
export function localDay(now: Date, timeZone: string): { start: Date; end: Date } {
  const ymd = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  const midnight = (day: string) => {
    const guess = new Date(`${day}T00:00:00Z`);
    return new Date(guess.getTime() - offsetMs(guess, timeZone));
  };
  const next = new Date(Date.parse(`${ymd}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  return { start: midnight(ymd), end: midnight(next) };
}

function offsetMs(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(at);
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const asUtc = Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second"));
  return asUtc - at.getTime();
}
