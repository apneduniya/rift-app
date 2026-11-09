/** How someone signed out can accept an invite: one of the portal's sign-ins. */
export type SignInVia = "google" | "microsoft" | "email";

export type SignInsOn = Record<SignInVia, boolean>;

const START: Record<SignInVia, string> = {
  google: "/api/oauth/google/start",
  microsoft: "/api/oauth/microsoft/start",
  email: "/signin/email",
};

/**
 * The "Accept with …" buttons the join page shows someone signed out, in order: every sign-in the
 * portal has. Email was missing, so a portal with only email on showed no button (OT-058).
 */
export function joinSignIns(on: SignInsOn): SignInVia[] {
  return (["google", "microsoft", "email"] as const).filter((v) => on[v]);
}

/**
 * Where "Accept with …" goes once the invite is saved for the next sign-in. A form without `via`
 * is Google's, as before. Null when that sign-in is off: nothing is saved, the page shows again.
 */
export function signInStart(via: unknown, on: SignInsOn): string | null {
  const v: SignInVia = via === "microsoft" || via === "email" ? via : "google";
  return on[v] ? START[v] : null;
}
