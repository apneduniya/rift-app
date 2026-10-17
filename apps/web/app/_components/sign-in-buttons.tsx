import { buttonClass } from "./ui";
import { GoogleMark } from "./google-button";

/** Microsoft's four squares (decorative; the button names it). */
export function MicrosoftMark() {
  return (
    <span className="-ml-1 flex size-7 items-center justify-center" aria-hidden>
      <svg width="17" height="17" viewBox="0 0 21 21">
        <path fill="#f25022" d="M1 1h9v9H1z" />
        <path fill="#7fba00" d="M11 1h9v9h-9z" />
        <path fill="#00a4ef" d="M1 11h9v9H1z" />
        <path fill="#ffb900" d="M11 11h9v9h-9z" />
      </svg>
    </span>
  );
}

/**
 * "Continue with Google" and "Continue with Microsoft" (sign-in only). Each is a plain link to its
 * OAuth start route (a full navigation, no prefetch), shown only when configured.
 */
export function SignInButtons({
  google,
  microsoft,
  next = null,
}: {
  google: boolean;
  microsoft: boolean;
  /** A page to return to after sign-in (`RETURN_PAGES`). */
  next?: string | null;
}) {
  const query = next ? `?next=${encodeURIComponent(next)}` : "";
  return (
    <div className="space-y-2.5">
      {google && (
        <a href={`/api/oauth/google/start${query}`} className={buttonClass.primary}>
          <GoogleMark />
          Continue with Google
        </a>
      )}
      {microsoft && (
        <a href={`/api/oauth/microsoft/start${query}`} className={buttonClass.secondary}>
          <MicrosoftMark />
          Continue with Microsoft
        </a>
      )}
      {!google && !microsoft && (
        <p role="alert" className="text-center text-[15px] text-muted">
          Sign-in isn&rsquo;t set up here yet.
        </p>
      )}
    </div>
  );
}
