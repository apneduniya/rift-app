import { Composio, ComposioMultipleConnectedAccountsError } from "@composio/core";

/**
 * Connecting apps through Composio (ADR-0019), server-side only. Composio's user id is the Rift
 * user id. Composio holds the app's tokens; Rift keeps only the toolkit and Composio's connected
 * account id. Connected account objects from the SDK can carry credentials, so only `id`,
 * `status` and `toolkit.slug` are ever read from them — nothing else is stored or logged.
 */
export type AppStatus = "ok" | "needs_reauth" | "revoked" | "pending";

export type ConnectStart =
  | { kind: "redirect"; url: string; externalAccountId: string }
  | { kind: "connected"; externalAccountId: string };

export interface AppConnector {
  /** Starts a connection for this user and toolkit; Composio returns to `callbackUrl`. */
  start(userId: string, toolkit: string, callbackUrl: string): Promise<ConnectStart>;
  /** Live status of this user's Composio accounts, by connected account id. */
  statuses(userId: string): Promise<Map<string, { toolkit: string; status: AppStatus }>>;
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
    this.client = new Composio({ apiKey, allowTracking: false });
  }

  async start(userId: string, toolkit: string, callbackUrl: string): Promise<ConnectStart> {
    const authConfigId = await this.authConfigFor(toolkit);
    try {
      const request = await this.client.connectedAccounts.link(userId, authConfigId, {
        callbackUrl,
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
      const id = list.items[0]?.id;
      if (!id) throw error;
      return { kind: "connected", externalAccountId: id };
    }
  }

  async statuses(userId: string): Promise<Map<string, { toolkit: string; status: AppStatus }>> {
    const list = await this.client.connectedAccounts.list({ userIds: [userId], limit: 100 });
    return new Map(
      list.items.map((a) => [a.id, { toolkit: a.toolkit.slug, status: mapStatus(a.status) }]),
    );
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

  async statuses(): Promise<Map<string, { toolkit: string; status: AppStatus }>> {
    return new Map();
  }
}

/**
 * Deployed without COMPOSIO_API_KEY: connecting fails visibly ("We couldn't reach …") instead of
 * pretending to connect.
 */
export class UnavailableConnector implements AppConnector {
  async start(): Promise<ConnectStart> {
    throw new Error("Composio is not configured (COMPOSIO_API_KEY)");
  }

  async statuses(): Promise<Map<string, { toolkit: string; status: AppStatus }>> {
    return new Map();
  }
}
