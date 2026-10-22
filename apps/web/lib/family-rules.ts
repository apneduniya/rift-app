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
