import { Composio } from "@composio/core";
import {
  accountLabel,
  APP_TOOLKIT_VERSIONS,
  APP_TOOLKITS,
  profileEmail,
  toolkitOfAction,
} from "@rift/core";
import {
  type AppAccountRow,
  appAccounts,
  type Database,
  setAccountEmail,
  withUser,
} from "@rift/db";
import type { AppAccount, AppResult, AppsClient } from "@rift/tools";

/**
 * Runs app actions through Composio for a user (ADR-0019). Composio holds the tokens; Rift maps
 * the account label the model chose (the address) to the user's own connection server-side, and
 * pins each toolkit's version, so a Composio release can't change behaviour without a code
 * change. The API key stays in the toolhost.
 */
export interface ComposioExecutor {
  execute(
    action: string,
    body: { userId: string; connectedAccountId: string; arguments: Record<string, unknown> },
  ): Promise<{ successful: boolean; data?: unknown; error?: string | null }>;
}

/** One JSON line per event, metadata only (ADR-0013): ids, toolkit, action, error class. */
export type AppLog = (event: Record<string, unknown>) => void;
const stdoutLog: AppLog = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);

/** An error's class and code, never its message: SDK messages can echo request details. */
export function errorKind(error: unknown): string {
  if (!(error instanceof Error)) return "unknown";
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && /^[\w.-]{1,60}$/.test(code)
    ? `${error.name}:${code}`
    : error.name;
}

export class ComposioApps implements AppsClient {
  constructor(
    private readonly db: Database,
    private readonly client: ComposioExecutor,
    private readonly log: AppLog = stdoutLog,
  ) {}

  static withKey(apiKey: string, db: Database): ComposioApps {
    const composio = new Composio({
      apiKey,
      allowTracking: false,
      toolkitVersions: { ...APP_TOOLKIT_VERSIONS },
    });
    return new ComposioApps(db, {
      execute: (action, body) =>
        composio.tools.execute(action, body, { signal: AbortSignal.timeout(20_000) }),
    });
  }

  async accounts(userId: string, toolkits: readonly string[]): Promise<AppAccount[]> {
    const rows = await this.rows(userId, toolkits);
    const seen = new Set<string>();
    const out: AppAccount[] = [];
    // Newest first, so a reconnected account wins over an older row with the same address.
    for (const row of rows.toReversed()) {
      const label = accountLabel(row);
      const provider = APP_TOOLKITS[row.toolkit]?.provider;
      if (!provider || seen.has(`${row.toolkit}:${label}`)) continue;
      seen.add(`${row.toolkit}:${label}`);
      out.push({ id: row.id, label, provider, toolkit: row.toolkit, sharing: row.sharing });
    }
    return out.toReversed();
  }

  async execute(
    userId: string,
    action: string,
    args: Record<string, unknown>,
    account?: string,
  ): Promise<AppResult> {
    const toolkit = toolkitOfAction(action);
    if (!toolkit) return { ok: false, error: `Unknown app action ${action}` };
    const rows = await this.rows(userId, [toolkit.slug]);
    const wanted = account?.trim().toLowerCase();
    const row = rows
      .toReversed()
      .find((r) => wanted === undefined || accountLabel(r).toLowerCase() === wanted);
    if (!row)
      return { ok: false, error: wanted ? "no such account" : "not connected", notConnected: true };
    return this.run(userId, row.externalAccountId, action, args);
  }

  /** Working connections, labelled: an address not yet known is looked up once and stored. */
  private async rows(userId: string, toolkits: readonly string[]): Promise<AppAccountRow[]> {
    const rows = (await withUser(this.db, userId, (tx) => appAccounts(tx, toolkits))).filter(
      (r) => r.status === "ok",
    );
    for (const row of rows) {
      if (row.email !== null) continue;
      const profile = APP_TOOLKITS[row.toolkit]?.profile;
      if (!profile) continue;
      const r = await this.run(userId, row.externalAccountId, profile.action, profile.args);
      const email = r.ok ? profileEmail(r.data) : null;
      if (!email) continue;
      await withUser(this.db, userId, (tx) => setAccountEmail(tx, row.id, email));
      row.email = email.trim().toLowerCase();
    }
    return rows;
  }

  private async run(
    userId: string,
    connectedAccountId: string,
    action: string,
    args: Record<string, unknown>,
  ): Promise<AppResult> {
    try {
      const r = await this.client.execute(action, {
        userId,
        connectedAccountId,
        arguments: args,
      });
      if (r.successful) return { ok: true, data: r.data };
      // The app's own error text can quote mail or events: logged as a fact, not its words.
      this.log({ event: "app_action_failed", userId, action, error: "app_returned_error" });
      return { ok: false, error: r.error ?? "the app returned an error" };
    } catch (error: unknown) {
      // Never pass SDK errors through verbatim: they can echo request details.
      this.log({ event: "app_action_failed", userId, action, error: errorKind(error) });
      return { ok: false, error: error instanceof Error ? error.name : "request failed" };
    }
  }
}
