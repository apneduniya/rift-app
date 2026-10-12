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
  /** Tile colour behind the app's initial (no third-party logos). */
  tint: string;
  /** Sign-in email domains that move this app to the top (Outlook for hotmail.com, …). */
  boostDomains?: readonly string[];
}

export const APP_CATALOG: readonly CatalogApp[] = [
  {
    id: "google-calendar",
    name: "Google Calendar",
    oneLine: "See your family's week, remind you, and add events you agree to.",
    provider: "composio",
    toolkit: "googlecalendar",
    status: "available",
    rank: 1,
    tint: "#1279bb",
  },
  {
    id: "gmail",
    name: "Gmail",
    oneLine: "Spot school notices, bills and bookings. Never sends without asking.",
    provider: "composio",
    toolkit: "gmail",
    status: "available",
    rank: 2,
    tint: "#c5221f",
  },
  {
    id: "outlook",
    name: "Outlook",
    oneLine: "Mail and calendar: the same help for your Outlook or Hotmail.",
    provider: "composio",
    toolkit: "outlook",
    status: "available",
    rank: 3,
    tint: "#0f6cbd",
    boostDomains: ["outlook.com", "hotmail.com", "live.com", "msn.com"],
  },
  {
    id: "notion",
    name: "Notion",
    oneLine: "Read and add to pages you choose.",
    provider: "composio",
    toolkit: "notion",
    status: "available",
    rank: 4,
    tint: "#25252d",
  },
  {
    id: "todoist",
    name: "Todoist",
    oneLine: "Add tasks and see what's due.",
    provider: "composio",
    toolkit: "todoist",
    status: "available",
    rank: 5,
    tint: "#c53727",
  },
  {
    id: "apple-calendar",
    name: "Apple Calendar",
    oneLine: "See your iCloud calendar alongside the rest.",
    provider: "direct",
    status: "soon",
    rank: 6,
    tint: "#6e7078",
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

/** An app that can be connected now through Composio, by catalog id. */
export function connectableApp(id: string | null): (CatalogApp & { toolkit: string }) | null {
  const app = APP_CATALOG.find((a) => a.id === id);
  return app && app.status === "available" && app.provider === "composio" && app.toolkit
    ? { ...app, toolkit: app.toolkit }
    : null;
}

/** Toolkits the catalog can connect now (for adopting connections Composio finished later). */
export const CONNECTABLE_TOOLKITS: ReadonlySet<string> = new Set(
  APP_CATALOG.flatMap((a) => (a.status === "available" && a.toolkit ? [a.toolkit] : [])),
);
