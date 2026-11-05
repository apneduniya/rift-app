import { removalPlanLoss } from "@/lib/leave-copy";

/**
 * Family wording shared by the server page and its client forms (not a client module, so the
 * server can call it): what removing someone does, and whose each colour is.
 */
interface FamilyPerson {
  id: string;
  name: string;
  role: "admin" | "co_admin" | "adult" | "child" | "child_profile";
  colour: string | null;
  planRelying: number;
  iRelyOnPlan: boolean;
}

/** What removing someone does, said before it happens (the same path as leaving, ADR-0021). */
export function removeTitle(m: Pick<FamilyPerson, "name" | "role">): string {
  return m.role === "child_profile"
    ? `Remove ${m.name}'s profile from the family?`
    : `Remove ${m.name} from the family?`;
}

export function removeConsequence(
  m: Pick<FamilyPerson, "name" | "role" | "planRelying" | "iRelyOnPlan">,
): string | null {
  if (m.role === "child_profile") return null;
  return `Their calendars leave the family's week, an AI plan they share stops being shared, and they're signed out.${removalPlanLoss(m)} Otie tells them, and anyone who relied on their plan, in their chats.`;
}

/** Colour → the first name of whoever has it, leaving out `except`. */
export function takenBy(
  members: ReadonlyArray<Pick<FamilyPerson, "id" | "name" | "colour">>,
  except?: string,
): Record<string, string> {
  return Object.fromEntries(
    members.flatMap((m) => (m.colour && m.id !== except ? [[m.colour, m.name]] : [])),
  );
}
