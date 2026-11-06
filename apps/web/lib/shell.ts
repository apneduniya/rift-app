import "server-only";
import { childKeys, localDate } from "@rift/core";
import {
  type ChatStyle,
  type Database,
  type MemberColour,
  myFamily,
  schema,
  schoolChildren,
  tripList,
  withUser,
} from "@rift/db";
import { eq } from "drizzle-orm";
import { listApprovals } from "./activity";
import type { Progress } from "./onboarding";
import { tripNavLabel, upcomingTrips } from "./trip";

/**
 * What the app shell needs on every signed-in page (docs/design/otie-ui-integration.md §8.4):
 * who is looking, their family, how many approvals wait, which School pages they can open, and
 * their family's trips that aren't over yet (ADR-0029).
 * Read under the person's own RLS, like each page; the shell never decides access, it only
 * links to pages whose own checks run again.
 */
export interface ShellData {
  name: string;
  roleLabel: string;
  family: string | null;
  colour: MemberColour | null;
  style: ChatStyle | null;
  parent: boolean;
  pending: number;
  /** One School page per child the person may open (parents: every child; a child: their own). */
  schools: Array<{ key: string; name: string; me: boolean }>;
  /** The family's trips that aren't over yet, soonest first (one Trip page each). */
  trips: Array<{ id: string; title: string; label: string; short: string }>;
}

const ROLE_LABEL: Record<string, string> = {
  admin: "Parent · owner",
  co_admin: "Parent · co-admin",
  adult: "Adult · own chat",
  child: "Child · own chat",
  child_profile: "Child · profile",
};

const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;

export async function loadShell(db: Database, p: Progress, now: Date): Promise<ShellData> {
  const [{ schools, trips }, { pending }] = await Promise.all([
    withUser(db, p.userId, async (tx) => {
      if (!p.member) return { schools: [], trips: [] };
      const family = await myFamily(tx);
      const keys = childKeys(
        family
          .filter((m) => m.role === "child" || m.role === "child_profile")
          .map((m) => ({ id: m.id, name: m.name })),
      );
      const [visible, allTrips, [user]] = await Promise.all([
        schoolChildren(tx),
        tripList(tx),
        tx
          .select({ timeZone: schema.users.timeZone })
          .from(schema.users)
          .where(eq(schema.users.id, p.userId)),
      ]);
      const today = localDate(now, user?.timeZone ?? "Asia/Singapore");
      return {
        schools: visible.flatMap((c) => {
          const key = keys.get(c.memberId);
          return key ? [{ key, name: firstName(c.name), me: c.me }] : [];
        }),
        trips: upcomingTrips(allTrips, today).map((t) => ({
          id: t.id,
          title: t.title,
          ...tripNavLabel(t.title),
        })),
      };
    }),
    listApprovals(db, p.userId, now),
  ]);
  const role = p.role ?? p.member?.role ?? null;
  return {
    name: p.displayName ?? "You",
    roleLabel: role ? (ROLE_LABEL[role] ?? "") : "",
    family: p.member?.householdName ?? null,
    colour: p.member?.colour ?? null,
    style: p.member?.style ?? null,
    parent: role === "admin" || role === "co_admin",
    pending: pending.length,
    schools,
    trips,
  };
}
