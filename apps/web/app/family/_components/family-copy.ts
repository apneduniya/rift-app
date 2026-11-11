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

/** Why a role change or hand-over was refused (`?error=` on the member's drawer). */
export function roleRefusal(reason: string | null): string | null {
  if (!reason) return null;
  return (
    {
      not_allowed: "Only the family's owner or a co-admin can change roles, and never the owner's.",
      bad_member: "They aren't in your family with their own chat any more.",
      handover_not_allowed: "Only the family's owner can hand the family over.",
      handover_bad_member: "They aren't a co-admin any more, so they can't take over the family.",
    }[reason] ?? "That didn't work. Try again."
  );
}

/** The role changes a parent is offered for someone (ADR-0035); none for the owner or a profile. */
export function roleChoices(
  role: FamilyPerson["role"],
): Array<{ role: "co_admin" | "adult" | "child"; label: string; says: string }> {
  const co = {
    role: "co_admin" as const,
    label: "Make a co-admin",
    says: "They help run the family: invite and remove people, change roles, and see the parents' pages (children's School pages and WhatsApp, logins shared with parents, booking references).",
  };
  const adult = {
    role: "adult" as const,
    label: "Make an adult",
    says: "Their own chat, accounts and Family Week, without the parents' pages.",
  };
  const child = {
    role: "child" as const,
    label: "Make a child",
    says: "Their own chat and School page; the parents see their School page.",
  };
  // Any role to any other in one step (Adarsh, 2026-11-07: "make it simple").
  if (role === "co_admin") return [adult, child];
  if (role === "adult") return [co, child];
  if (role === "child") return [co, adult];
  return [];
}

/** What changing someone's role does, said before it happens. */
export function roleChangeConsequence(
  from: FamilyPerson["role"],
  to: "co_admin" | "adult" | "child",
): string {
  const lines: string[] = [];
  if (from === "co_admin")
    lines.push(
      "An AI plan they share stops being shared, and any WhatsApp they linked for Otie to read is unlinked. Logins they saved for only themselves are deleted, and school-portal reads they started stop. Making them a co-admin again doesn't bring the logins back.",
    );
  if (from === "child")
    lines.push("A phone of theirs a parent linked for Otie to read is unlinked.");
  if (to === "child") lines.push("Anything they handle in “who handles what” goes back to nobody.");
  lines.push("Otie tells them in their chat.");
  return lines.join(" ");
}
