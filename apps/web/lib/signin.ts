import "server-only";
import { clearSignupCookies, getPendingJoin, startSession } from "./dal";
import { db } from "./db";
import { acceptInvite } from "./family";
import { RETURN_PAGES, type ReturnPage } from "./names";
import { getProgress, landingPath, type SignInIdentity, signIn, startMyFamily } from "./onboarding";

/**
 * The end of a Google or Microsoft sign-in, shared by both callbacks: one account per person
 * (`signIn`), a fresh session, then either the invite the person accepted before signing in
 * (bound to this signed-in person, in one transaction) or, for someone starting out, their own
 * family as its admin. Returns where to send them.
 */
export async function finishSignIn(
  identity: SignInIdentity,
  name: string | null,
  next: ReturnPage | null = null,
): Promise<string | null> {
  const result = await signIn(db(), identity, name);
  if (!result) return null;
  await startSession(result.userId);
  const join = await getPendingJoin();
  await clearSignupCookies();
  if (join) {
    const outcome = await acceptInvite(db(), result.userId, join);
    if (outcome !== "joined" && outcome !== "already_member") {
      // Never leave an account without a family: a family of their own, which a fresh invite
      // still replaces later (redeem moves people who are alone in theirs).
      await startMyFamily(db(), result.userId);
      return `/join/${join}?error=${outcome}`;
    }
  } else {
    await startMyFamily(db(), result.userId);
  }
  // A live page the person was opening (the link in their chat) comes first; it checks access.
  if (next) return RETURN_PAGES[next];
  const progress = await getProgress(db(), result.userId);
  return progress ? landingPath(progress) : "/";
}
