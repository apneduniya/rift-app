/**
 * Apps offered at sign-up (step 3, optional; docs/research/apps-step.md §4). Data-driven: change
 * order, copy or status here. Apps connect through Composio (ADR-0019) with Composio-managed
 * sign-in for the beta; `toolkit` is Composio's toolkit slug. Copy avoids jargon (no
 * "integration", "scope", "token"…).
 */
export interface CatalogApp {
  id: string;
  name: string;
  /** What Rift does with it, in plain words. */
  oneLine: string;
  provider: "composio" | "direct";
  /** Composio toolkit slug (composio apps). */
  toolkit?: string;
  status: "available" | "soon" | "hidden";
  rank: number;
  /**
   * The app's logo in public/ (from its Composio toolkit, fetched by scripts/fetch-app-logos.ts);
   * none for apps Composio doesn't cover, which show a neutral glyph instead.
   */
  logo?: string;
  /** Sign-in email domains that move this app to the top (Outlook for hotmail.com, …). */
  boostDomains?: readonly string[];
}

export const APP_CATALOG: readonly CatalogApp[] = [
  {
    id: "google-calendar",
    name: "Google Calendar",
    oneLine: "See the family's week and add events you agree to.",
    provider: "composio",
    toolkit: "googlecalendar",
    status: "available",
    rank: 1,
    logo: "/logos/apps/google-calendar.svg",
  },
  {
    id: "gmail",
    name: "Gmail",
    oneLine: "Spot school notices, bills and bookings.",
    provider: "composio",
    toolkit: "gmail",
    status: "available",
    rank: 2,
    logo: "/logos/apps/gmail.svg",
  },
  {
    id: "outlook",
    name: "Outlook",
    oneLine: "Mail and calendar, for Outlook and Hotmail.",
    provider: "composio",
    toolkit: "outlook",
    status: "available",
    rank: 3,
    logo: "/logos/apps/outlook.svg",
    boostDomains: ["outlook.com", "hotmail.com", "live.com", "msn.com"],
  },
  {
    // Connected from chat (app_connect_link) until the portal's accounts step shows it.
    id: "teams",
    name: "Teams",
    oneLine: "Teams meetings and messages.",
    provider: "composio",
    toolkit: "microsoft_teams",
    status: "hidden",
    rank: 7,
  },
  {
    id: "notion",
    name: "Notion",
    oneLine: "Read and add to pages you choose.",
    provider: "composio",
    toolkit: "notion",
    status: "available",
    rank: 4,
    logo: "/logos/apps/notion.svg",
  },
  {
    id: "todoist",
    name: "Todoist",
    oneLine: "Add tasks and see what's due.",
    provider: "composio",
    toolkit: "todoist",
    status: "available",
    rank: 5,
    logo: "/logos/apps/todoist.svg",
  },
  {
    id: "apple-calendar",
    name: "Apple Calendar",
    oneLine: "Your iCloud calendar, alongside the rest.",
    provider: "direct",
    status: "soon",
    rank: 6,
  },
];

/** Cards in display order: by rank, with a matching sign-in email domain moved to the top. */
export function appsFor(signInEmail: string | null): CatalogApp[] {
  const domain = signInEmail?.split("@")[1]?.toLowerCase() ?? "";
  const boosted = (a: CatalogApp) => (a.boostDomains?.includes(domain) ? 0 : 1);
  return APP_CATALOG.filter((a) => a.status !== "hidden").toSorted(
    (a, b) => boosted(a) - boosted(b) || a.rank - b.rank,
  );
}

/**
 * An app that can be connected now through Composio, by catalog id. Chat links (`fromChat`) may
 * also connect apps the portal doesn't list yet (status "hidden").
 */
export function connectableApp(
  id: string | null,
  opts: { fromChat?: boolean } = {},
): (CatalogApp & { toolkit: string }) | null {
  const app = APP_CATALOG.find((a) => a.id === id);
  const offered = app?.status === "available" || (opts.fromChat && app?.status === "hidden");
  return app && offered && app.provider === "composio" && app.toolkit
    ? { ...app, toolkit: app.toolkit }
    : null;
}

/**
 * Apps added with one tap, in order: "google" signs in to Gmail, then straight on to Google
 * Calendar. Composio keeps one connection per app, so it is two Google sign-ins back to back; a
 * person who added only Gmail got a Family Week with nothing in it.
 */
const BUNDLES: Readonly<Record<string, readonly string[]>> = {
  google: ["gmail", "google-calendar"],
};

/**
 * What `/api/apps/connect?app=<id>` starts: the app itself, or a bundle's first app, and the app
 * to connect once that one is done (null when there is none).
 */
export function connectPlan(id: string | null): { first: string | null; next: string | null } {
  const bundle = id ? BUNDLES[id] : undefined;
  if (!bundle) return { first: id, next: null };
  return { first: bundle[0] ?? null, next: bundle[1] ?? null };
}

/**
 * The Google row on the accounts step: both apps in one tap, or only the one still missing when
 * the other is connected (no second Gmail sign-in just to add Calendar).
 */
export function googleRow(connected: { gmail: boolean; calendar: boolean }): {
  app: string;
  logos: readonly string[];
  label: string;
} {
  if (connected.gmail && !connected.calendar)
    return { app: "google-calendar", logos: ["google-calendar"], label: "Google Calendar" };
  if (connected.calendar && !connected.gmail)
    return { app: "gmail", logos: ["gmail"], label: "Gmail" };
  return { app: "google", logos: ["gmail", "google-calendar"], label: "Gmail and Google Calendar" };
}

/** The connect route for `app` (a catalog id), keeping `?another=1`. */
export function connectPath(app: string, another: boolean): string {
  return `/api/apps/connect?app=${encodeURIComponent(app)}${another ? "&another=1" : ""}`;
}

/** Toolkits the catalog can connect now (for adopting connections Composio finished later). */
export const CONNECTABLE_TOOLKITS: ReadonlySet<string> = new Set(
  APP_CATALOG.flatMap((a) => (a.status !== "soon" && a.toolkit ? [a.toolkit] : [])),
);
