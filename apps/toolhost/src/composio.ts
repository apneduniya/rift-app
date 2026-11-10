import { Composio } from "@composio/core";
import {
  accountLabel,
  APP_TOOLKIT_VERSIONS,
  APP_TOOLKITS,
  errorKind,
  grantedScopes,
  hasRequiredScope,
  logUserId,
  profileEmail,
  REQUIRED_SCOPES,
  toolkitOfAction,
} from "@rift/core";
import {
  type AppAccountRow,
  appAccounts,
  type Database,
  setAccountEmail,
  withUser,
} from "@rift/db";
import type { AppAccount, AppResult, AppsClient, UnscopedApp } from "@rift/tools";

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
  /** The scopes each of the user's Composio connections was granted (null: not reported). */
  scopes?(userId: string): Promise<Map<string, string[] | null>>;
}

/** One JSON line per event, metadata only (ADR-0013): hashed user id, action, error class. */
export type AppLog = (event: Record<string, unknown>) => void;
const stdoutLog: AppLog = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);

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
      // Its info and warn lines name the raw user id (e.g. [Warn:AllowMultiple]); our own logs
      // hash it (ADR-0013). Errors still surface (review bot on #73).
      logLevel: "error",
      toolkitVersions: { ...APP_TOOLKIT_VERSIONS },
    });
    return new ComposioApps(db, {
      execute: (action, body) =>
        composio.tools.execute(action, body, { signal: AbortSignal.timeout(20_000) }),
      // Connected account objects can carry credentials: only the id and the scopes are read.
      scopes: async (userId) => {
        const list = await composio.connectedAccounts.list({ userIds: [userId], limit: 100 });
        return new Map(list.items.map((a) => [a.id, grantedScopes(a)]));
      },
    });
  }

  async accounts(
    userId: string,
    toolkits: readonly string[],
    skip?: ReadonlySet<string>,
  ): Promise<AppAccount[]> {
    const rows = await this.rows(userId, toolkits, true, skip);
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
    const wanted = account?.trim().toLowerCase();
    const pick = (rows: AppAccountRow[]) =>
      rows
        .toReversed()
        .find((r) => wanted === undefined || accountLabel(r).toLowerCase() === wanted);
    // A label that names a row as stored needs no profile reads of the others (OT-061: one
    // without its scope would be called on every mail alert run).
    const row =
      (wanted === undefined ? undefined : pick(await this.rows(userId, [toolkit.slug], false))) ??
      pick(await this.rows(userId, [toolkit.slug]));
    if (!row)
      return { ok: false, error: wanted ? "no such account" : "not connected", notConnected: true };
    return this.run(userId, row.externalAccountId, action, args);
  }

  /**
   * OT-061: Google lets people untick a scope and Composio still says ACTIVE, so a Gmail
   * connection without Gmail access stayed `ok` and every mail alert run called it and failed.
   * Only connections still without an address are asked about (the profile read that labels one
   * needs the same scope), so a working mailbox costs one look at Composio, ever. Nothing is
   * changed here: the worker marks them `needs_reauth` and tells the person in one transaction.
   */
  async unscoped(userId: string, toolkits: readonly string[]): Promise<UnscopedApp[]> {
    if (!this.client.scopes) return [];
    const unlabelled = (await withUser(this.db, userId, (tx) => appAccounts(tx, toolkits))).filter(
      (r) => r.status === "ok" && r.email === null && REQUIRED_SCOPES[r.toolkit],
    );
    if (unlabelled.length === 0) return [];
    const granted = await this.client.scopes(userId);
    const found = unlabelled
      .filter((r) => !hasRequiredScope(r.toolkit, granted.get(r.externalAccountId) ?? null))
      .map((r) => ({ id: r.id, toolkit: r.toolkit }));
    for (const f of found)
      this.log({ event: "app_missing_scope", user: logUserId(userId), toolkit: f.toolkit });
    return found;
  }

  /**
   * Working connections, labelled: an address not yet known is looked up once and stored (not
   * with `label` false). `skip`: our row ids left out.
   */
  private async rows(
    userId: string,
    toolkits: readonly string[],
    label = true,
    skip?: ReadonlySet<string>,
  ): Promise<AppAccountRow[]> {
    const rows = (await withUser(this.db, userId, (tx) => appAccounts(tx, toolkits))).filter(
      (r) => r.status === "ok" && !skip?.has(r.id),
    );
    if (!label) return rows;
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
      this.log({
        event: "app_action_failed",
        user: logUserId(userId),
        action,
        error: "app_returned_error",
      });
      return { ok: false, error: r.error ?? "the app returned an error" };
    } catch (error: unknown) {
      // Never pass SDK errors through verbatim: they can echo request details.
      this.log({
        event: "app_action_failed",
        user: logUserId(userId),
        action,
        error: errorKind(error),
      });
      return { ok: false, error: error instanceof Error ? error.name : "request failed" };
    }
  }
}
