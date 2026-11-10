/**
 * The Composio toolkits Rift uses for mail, calendars and Teams (ADR-0019), shared by the toolhost
 * (which runs actions) and the portal (which connects accounts). Each toolkit's version is pinned,
 * so a Composio release can't change behaviour without a code change; every action slug used is
 * checked against the pinned version (docs/adr/0019-app-connectors.md, "As built: accounts").
 */
export type AppProvider = "google" | "microsoft";

export interface AppToolkit {
  slug: string;
  /** What people call it. */
  name: string;
  provider: AppProvider;
  /** Pinned Composio toolkit version. */
  version: string;
  /** A read-only action that returns the account's own address (the account's label). */
  profile: { action: string; args: Record<string, unknown> };
}

/** Microsoft profiles carry much more personal data: ask only for the address fields. */
const MS_PROFILE_FIELDS = ["mail", "userPrincipalName"];

export const APP_TOOLKITS: Readonly<Record<string, AppToolkit>> = {
  googlecalendar: {
    slug: "googlecalendar",
    name: "Google Calendar",
    provider: "google",
    version: "20261010_00",
    profile: { action: "GOOGLECALENDAR_GET_CURRENT_USER", args: {} },
  },
  gmail: {
    slug: "gmail",
    name: "Gmail",
    provider: "google",
    version: "20261010_00",
    profile: { action: "GMAIL_GET_PROFILE", args: { user_id: "me" } },
  },
  outlook: {
    slug: "outlook",
    name: "Outlook",
    provider: "microsoft",
    version: "20261014_00",
    profile: { action: "OUTLOOK_GET_PROFILE", args: { user_id: "me", select: MS_PROFILE_FIELDS } },
  },
  microsoft_teams: {
    slug: "microsoft_teams",
    name: "Teams",
    provider: "microsoft",
    version: "20261014_00",
    profile: {
      action: "MICROSOFT_TEAMS_GET_MY_PROFILE",
      args: { user_id: "me", select: MS_PROFILE_FIELDS.join(",") },
    },
  },
};

/** Pinned versions for the Composio client. */
export const APP_TOOLKIT_VERSIONS: Readonly<Record<string, string>> = Object.fromEntries(
  Object.values(APP_TOOLKITS).map((t) => [t.slug, t.version]),
);

/** The toolkit an action belongs to, from its slug prefix ("GMAIL_SEND_EMAIL" → gmail). */
export function toolkitOfAction(action: string): AppToolkit | undefined {
  return Object.values(APP_TOOLKITS)
    .toSorted((a, b) => b.slug.length - a.slug.length)
    .find((t) => action.startsWith(`${t.slug.toUpperCase()}_`));
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * The account's address from its profile action's result, and nothing else from it. Accepts the
 * result data whether or not Composio wraps it in `response_data`.
 */
export function profileEmail(data: unknown): string | null {
  const d = data as Record<string, unknown> | undefined;
  const inner = (d?.["response_data"] as Record<string, unknown> | undefined) ?? d;
  for (const key of ["emailAddress", "email", "mail", "userPrincipalName"]) {
    const v = inner?.[key];
    if (typeof v === "string" && EMAIL.test(v.trim())) return v.trim().toLowerCase();
  }
  return null;
}

/**
 * Scopes a connection is useless without: Google's consent screen lets people untick each one,
 * and Composio still reports the connection ACTIVE (staging, 2026-11-09: a Gmail connection with
 * only profile and email, so every mail read failed 403). Any one of a toolkit's list is enough.
 * Shared by the portal (Connections page) and the toolhost (mail alerts, OT-061).
 */
export const REQUIRED_SCOPES: Readonly<Record<string, readonly string[]>> = {
  gmail: [
    "https://mail.google.com/",
    "https://www.googleapis.com/auth/gmail.modify",
    "https://www.googleapis.com/auth/gmail.readonly",
  ],
  googlecalendar: [
    "https://www.googleapis.com/auth/calendar",
    "https://www.googleapis.com/auth/calendar.readonly",
    "https://www.googleapis.com/auth/calendar.events",
    "https://www.googleapis.com/auth/calendar.events.readonly",
  ],
};

const scopeOf = (o: unknown): unknown =>
  o && typeof o === "object" ? (o as Record<string, unknown>)["scope"] : undefined;

/** The scopes a connected account was granted, from its OAuth state; null when not reported. */
export function grantedScopes(account: { state?: unknown; data?: unknown }): string[] | null {
  const val = (account.state as { val?: unknown } | undefined)?.val;
  const raw = scopeOf(val) ?? scopeOf(account.data);
  if (Array.isArray(raw)) return raw.filter((s): s is string => typeof s === "string");
  if (typeof raw === "string") return raw.split(/[\s,]+/).filter(Boolean);
  return null;
}

/** False only when the scopes are known and none of the toolkit's required ones is there. */
export function hasRequiredScope(toolkit: string, scopes: readonly string[] | null): boolean {
  const need = REQUIRED_SCOPES[toolkit];
  if (!need || scopes === null) return true;
  return need.some((s) => scopes.includes(s));
}

/** The label people and the agent see: the address, or a stable stand-in until it is known. */
export function accountLabel(row: { id: string; toolkit: string; email: string | null }): string {
  return (
    row.email ?? `${APP_TOOLKITS[row.toolkit]?.name ?? row.toolkit} account ${row.id.slice(-4)}`
  );
}
