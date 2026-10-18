/**
 * The school platforms the Vault knows (Otie MVP scope Part 7, test order), each with the exact
 * origin its login is saved for and the origins a read may load (ADR-0018 §6: per-platform
 * allowlist, enforced by the browser runner, not the model).
 *
 * Public facts used (school guides, read 2026-10-18; to be confirmed in the live spike):
 * - SLS signs in at https://vle.learning.moe.edu.sg/login with "Login with MIMS"; P1–P2 may have a
 *   separate SLS login. The MIMS sign-in is at https://idp.mims.moe.gov.sg (older guides:
 *   https://mims.moe.gov.sg). The username is the student's iCON address. No 2FA for students.
 * - One MIMS login also opens Google Classroom (Student iCON) and Microsoft Teams.
 * - Parents Gateway is the parent's own account, signed in with Singpass (2FA on the phone):
 *   nothing is typed into Otie for it.
 */
export type PlatformId = "mims" | "parents_gateway" | "other";

export interface Platform {
  id: PlatformId;
  /** What the Vault page shows. */
  name: string;
  /** What one login covers, in plain words. */
  covers: string;
  /** Whose account it is. */
  holder: "child" | "parent" | "either";
  /** The exact origin the login is saved for. Null for "other" (the parent gives the address). */
  origin: string | null;
  /** Origins a read with this login may load (navigation and subresources). */
  allowedOrigins: readonly string[];
  /** Nothing is typed into Otie (the sign-in happens on the parent's phone). */
  noPassword: boolean;
  /** A login check the portal is known to ask for, if any. */
  check: "none" | "singpass" | "unknown";
  /** The code-driven reader for this platform, if there is one. */
  reader: { id: "mims_sls"; testedLive: false } | null;
}

export const PLATFORMS: Readonly<Record<PlatformId, Platform>> = {
  mims: {
    id: "mims",
    name: "MIMS",
    covers: "SLS, Google Classroom and Teams",
    holder: "child",
    origin: "https://vle.learning.moe.edu.sg",
    allowedOrigins: [
      "https://vle.learning.moe.edu.sg",
      "https://idp.mims.moe.gov.sg",
      "https://mims.moe.gov.sg",
    ],
    noPassword: false,
    check: "none",
    reader: { id: "mims_sls", testedLive: false },
  },
  parents_gateway: {
    id: "parents_gateway",
    name: "Parents Gateway",
    covers: "Forms and announcements from school",
    holder: "parent",
    origin: "https://pg.moe.edu.sg",
    allowedOrigins: ["https://pg.moe.edu.sg", "https://id.singpass.gov.sg"],
    noPassword: true,
    check: "singpass",
    // No reader until the legal check of the Singpass terms (ADR-0017 as built).
    reader: null,
  },
  other: {
    id: "other",
    name: "Other portal",
    covers: "Saved now; Otie reads it once the team has tested it",
    holder: "either",
    origin: null,
    allowedOrigins: [],
    noPassword: false,
    check: "unknown",
    reader: null,
  },
};

export const PLATFORM_IDS = Object.keys(PLATFORMS) as PlatformId[];

export function isPlatformId(v: unknown): v is PlatformId {
  return typeof v === "string" && (PLATFORM_IDS as string[]).includes(v);
}

/**
 * The exact https origin of a portal address a parent typed for "Other portal" (lower-cased,
 * punycode via URL, no path), or null. Only https; no credentials, IPs or local names.
 */
export function portalOrigin(input: string): string | null {
  let url: URL;
  try {
    url = new URL(
      /^[a-z][a-z0-9+.-]*:\/\//i.test(input.trim()) ? input.trim() : `https://${input.trim()}`,
    );
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  const host = url.hostname.toLowerCase();
  if (!host.includes(".") || /^[0-9.]+$/.test(host) || host.startsWith("[")) return null;
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return null;
  return url.origin.toLowerCase();
}

/**
 * Development and tests only (`BROWSER_DEV_ORIGINS`): run a platform's reader against a local
 * fake portal by mapping each real origin to a local one. Never set in staging or production;
 * the runner refuses it when `NODE_ENV=production`.
 */
export function mapOrigins(
  origins: readonly string[],
  map: Readonly<Record<string, string>>,
): string[] {
  return origins.map((o) => map[o] ?? o);
}
