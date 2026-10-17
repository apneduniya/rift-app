/** Quiet sign-out in the header of signed-in screens; the session is revoked server-side. */
export function SignOut() {
  return (
    <form action="/api/auth/signout" method="post">
      <button className="min-h-11 rounded-lg px-2 text-sm font-medium text-muted hover:text-ink">
        Sign out
      </button>
    </form>
  );
}
