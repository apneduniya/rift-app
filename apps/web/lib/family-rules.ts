/**
 * Small Family and access rules shared by the forms (client) and their actions (server). Nothing
 * here touches the database.
 */

/**
 * A child profile is for a young child without a phone: age 0 to 12, as the prototype's
 * "Add a child profile" asks (§6 #18). Chosen 2026-10-22 to match the prototype, for Adarsh to
 * confirm. Older children get their own chat through an invite. The database still allows 0 to
 * 30, so a profile saved earlier keeps its age until it is next edited.
 */
export const PROFILE_AGE = {
  min: 0,
  max: 12,
  error: "Use an age from 0 to 12. A child with a phone can have their own chat: invite them.",
} as const;

const first = (name: string) => name.trim().split(/\s+/)[0]?.toLowerCase() ?? "";

/**
 * The duplicate-child warning (live run 3, Adarsh 2026-10-22): a child or child profile already
 * in the family, or an open invite for a child, with the same first name as the child about to
 * be invited or added. Returns their name as the family sees it, or null. A warning only: twins
 * and cousins can share a name, so the parent can go ahead.
 */
export function sameChild(
  name: string,
  family: {
    members: ReadonlyArray<{ name: string; role: string }>;
    invites: ReadonlyArray<{ name: string; role: string }>;
  },
): string | null {
  const want = first(name);
  if (!want) return null;
  const child = family.members.find(
    (m) => (m.role === "child" || m.role === "child_profile") && first(m.name) === want,
  );
  if (child) return child.name;
  return family.invites.find((i) => i.role === "child" && first(i.name) === want)?.name ?? null;
}
