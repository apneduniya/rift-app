import { Composio, ComposioMultipleConnectedAccountsError } from "@composio/core";
import { APP_TOOLKIT_VERSIONS, APP_TOOLKITS, profileEmail } from "@rift/core";

/**
 * Connecting apps through Composio (ADR-0019), server-side only. Composio's user id is the Rift
 * user id. Composio holds the app's tokens; Rift keeps only the toolkit and Composio's connected
 * account id. Connected account objects from the SDK can carry credentials, so only `id`,
 * `status`, `createdAt`, `toolkit.slug` and the granted scopes (`state.val.scope`, to spot a
 * connection missing its permission) are ever read from them; nothing else is stored or logged.
 */
export type AppStatus = "ok" | "needs_reauth" | "revoked" | "pending";

export type ConnectStart =
  | { kind: "redirect"; url: string; externalAccountId: string }
  | { kind: "connected"; externalAccountId: string };

export interface LiveAccount {
  toolkit: string;
  status: AppStatus;
  /** When Composio created the connection (ISO), to tell a new account from older ones. */
  createdAt?: string;
  /** Composio says active, but Google didn't grant the scope the app needs (REQUIRED_SCOPES). */
  missingScope?: true;
}

export interface AppConnector {
  /**
   * Starts a connection for this user and toolkit; Composio returns to `callbackUrl`. With
   * `another`, a further account of a toolkit already connected (or a reconnect).
   */
  start(
    userId: string,
    toolkit: string,
    callbackUrl: string,
    opts?: { another?: boolean },
  ): Promise<ConnectStart>;
  /** Live status of this user's Composio accounts, by connected account id. */
  statuses(userId: string): Promise<Map<string, LiveAccount>>;
  /** The connection's own address, from the app's read-only profile action; null if unknown. */
  address(userId: string, externalAccountId: string, toolkit: string): Promise<string | null>;
  /** Deletes the connection at Composio (revoking its tokens there). */
  remove(externalAccountId: string): Promise<void>;
}

/**
 * Scopes a connection is useless without: Google's consent screen lets people untick each one,
 * and Composio still reports the connection ACTIVE (staging, 2026-11-09: a Gmail connection with
 * only profile and email, so every mail read failed 403). Any one of a toolkit's list is enough.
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

export function mapStatus(s: string): AppStatus {
  switch (s) {
    case "ACTIVE":
      return "ok";
    case "INITIATED":
    case "INITIALIZING":
      return "pending";
    case "REVOKED":
      return "revoked";
    default:
      return "needs_reauth"; // FAILED, EXPIRED, INACTIVE
  }
}

export class ComposioConnector implements AppConnector {
  private readonly client: Composio;
  private readonly authConfigs = new Map<string, string>();

  constructor(
    apiKey: string,
    /** Auth config id per toolkit, from env COMPOSIO_AUTH_CONFIG_<TOOLKIT> for this environment. */
    private readonly configured: Readonly<Record<string, string>>,
    /**
     * Dev and staging only: without a configured auth config, use (or create) a
     * Composio-managed one. Production uses Rift's own OAuth apps as custom auth configs, so the
     * consent screen says "Rift"; a missing one there is an error, never a silent fallback.
     */
    private readonly allowManaged: boolean,
  ) {
    this.client = new Composio({
      apiKey,
      allowTracking: false,
      // Its info and warn lines name the raw user id (e.g. [Warn:AllowMultiple]); our own logs
      // hash it (ADR-0013). Errors still surface (review bot on #73).
      logLevel: "error",
      toolkitVersions: { ...APP_TOOLKIT_VERSIONS },
    });
  }

  async start(
    userId: string,
    toolkit: string,
    callbackUrl: string,
    opts: { another?: boolean } = {},
  ): Promise<ConnectStart> {
    const authConfigId = await this.authConfigFor(toolkit);
    try {
      const request = await this.client.connectedAccounts.link(userId, authConfigId, {
        callbackUrl,
        ...(opts.another ? { allowMultiple: true } : {}),
      });
      if (!request.redirectUrl) throw new Error("Composio returned no sign-in link");
      return { kind: "redirect", url: request.redirectUrl, externalAccountId: request.id };
    } catch (error) {
      if (!(error instanceof ComposioMultipleConnectedAccountsError)) throw error;
      // Already connected for this user: record it rather than creating a second connection.
      const list = await this.client.connectedAccounts.list({
        userIds: [userId],
        authConfigIds: [authConfigId],
        statuses: ["ACTIVE"],
      });
      // Never adopt one that lacks the permission it exists for (a missing-scope connection whose
      // removal failed): a fresh sign-in instead (review bot on #73).
      const id = list.items.find((a) => hasRequiredScope(toolkit, grantedScopes(a)))?.id;
      if (id) return { kind: "connected", externalAccountId: id };
      if (list.items.length === 0) throw error;
      const fresh = await this.client.connectedAccounts.link(userId, authConfigId, {
        callbackUrl,
        allowMultiple: true,
      });
      if (!fresh.redirectUrl)
        throw new Error("Composio returned no sign-in link", { cause: error });
      return { kind: "redirect", url: fresh.redirectUrl, externalAccountId: fresh.id };
    }
  }

  async statuses(userId: string): Promise<Map<string, LiveAccount>> {
    const list = await this.client.connectedAccounts.list({ userIds: [userId], limit: 100 });
    return new Map(
      list.items.map((a) => {
        const status = mapStatus(a.status);
        // Connected without the permission it exists for: it needs connecting again.
        const missingScope = status === "ok" && !hasRequiredScope(a.toolkit.slug, grantedScopes(a));
        return [
          a.id,
          {
            toolkit: a.toolkit.slug,
            status: missingScope ? "needs_reauth" : status,
            createdAt: a.createdAt,
            ...(missingScope ? { missingScope: true } : {}),
          },
        ];
      }),
    );
  }

  async address(userId: string, externalAccountId: string, toolkit: string) {
    const profile = APP_TOOLKITS[toolkit]?.profile;
    if (!profile) return null;
    try {
      const r = await this.client.tools.execute(
        profile.action,
        { userId, connectedAccountId: externalAccountId, arguments: profile.args },
        { signal: AbortSignal.timeout(10_000) },
      );
      // Only the address is read from the profile; nothing else is kept or logged.
      return r.successful ? profileEmail(r.data) : null;
    } catch {
      return null;
    }
  }

  async remove(externalAccountId: string): Promise<void> {
    await this.client.connectedAccounts.delete(externalAccountId);
  }

  /** The configured auth config for a toolkit; in dev/staging a Composio-managed one if unset. */
  private async authConfigFor(toolkit: string): Promise<string> {
    const known = this.configured[toolkit] ?? this.authConfigs.get(toolkit);
    if (known) return known;
    if (!this.allowManaged)
      throw new Error(`COMPOSIO_AUTH_CONFIG_${toolkit.toUpperCase()} is not set`);
    const list = await this.client.authConfigs.list({ toolkit, isComposioManaged: true });
    const id =
      list.items[0]?.id ??
      (
        await this.client.authConfigs.create(toolkit, {
          type: "use_composio_managed_auth",
          name: `Rift ${toolkit}`,
        })
      ).id;
    this.authConfigs.set(toolkit, id);
    return id;
  }
}

/**
 * Development (RIFT_DEV_FAKE_APPS=1, or no COMPOSIO_API_KEY outside production): connecting
 * records a row at once, with no third party involved.
 */
export class FakeConnector implements AppConnector {
  async start(_userId: string, toolkit: string): Promise<ConnectStart> {
    return { kind: "connected", externalAccountId: `fake_${toolkit}_${crypto.randomUUID()}` };
  }

  async statuses(): Promise<Map<string, LiveAccount>> {
    return new Map();
  }

  async address(): Promise<string | null> {
    return null;
  }

  async remove(): Promise<void> {}
}

/**
 * Deployed without COMPOSIO_API_KEY: connecting fails visibly ("We couldn't reach …") instead of
 * pretending to connect.
 */
export class UnavailableConnector implements AppConnector {
  async start(): Promise<ConnectStart> {
    throw new Error("Composio is not configured (COMPOSIO_API_KEY)");
  }

  async statuses(): Promise<Map<string, LiveAccount>> {
    return new Map();
  }

  async address(): Promise<string | null> {
    return null;
  }

  async remove(): Promise<void> {
    throw new Error("Composio is not configured (COMPOSIO_API_KEY)");
  }
}
