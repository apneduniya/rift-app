import { Composio } from "@composio/core";
import { type Database, schema, withUser } from "@rift/db";
import type { AppsClient } from "@rift/tools";
import { and, desc, eq } from "drizzle-orm";

/**
 * Runs app actions through Composio for a user (ADR-0019). Composio holds the tokens; Rift picks the
 * user's own connected account for the toolkit and pins each toolkit's version, so a Composio
 * release can't change behaviour without a code change. The API key stays in the toolhost.
 */
const TOOLKIT_VERSIONS: Readonly<Record<string, string>> = {
  googlecalendar: "20261010_00",
  gmail: "20261010_00",
};

const ACTION_TOOLKIT: ReadonlyArray<[prefix: string, toolkit: string]> = [
  ["GOOGLECALENDAR_", "googlecalendar"],
  ["GMAIL_", "gmail"],
];

export class ComposioApps implements AppsClient {
  private readonly client: Composio;

  constructor(
    apiKey: string,
    private readonly db: Database,
  ) {
    this.client = new Composio({
      apiKey,
      allowTracking: false,
      toolkitVersions: { ...TOOLKIT_VERSIONS },
    });
  }

  async execute(userId: string, action: string, args: Record<string, unknown>) {
    const toolkit = ACTION_TOOLKIT.find(([p]) => action.startsWith(p))?.[1];
    if (!toolkit) return { ok: false as const, error: `Unknown app action ${action}` };
    const [account] = await withUser(this.db, userId, (tx) =>
      tx
        .select({ id: schema.connectedAccounts.externalAccountId })
        .from(schema.connectedAccounts)
        .where(
          and(
            eq(schema.connectedAccounts.toolkit, toolkit),
            eq(schema.connectedAccounts.status, "ok"),
          ),
        )
        .orderBy(desc(schema.connectedAccounts.updatedAt))
        .limit(1),
    );
    if (!account?.id) return { ok: false as const, error: "not connected", notConnected: true };
    try {
      const r = await this.client.tools.execute(
        action,
        { userId, connectedAccountId: account.id, arguments: args },
        { signal: AbortSignal.timeout(20_000) },
      );
      return r.successful
        ? { ok: true as const, data: r.data }
        : { ok: false as const, error: r.error ?? "the app returned an error" };
    } catch (error: unknown) {
      // Never pass SDK errors through verbatim: they can echo request details.
      return { ok: false as const, error: error instanceof Error ? error.name : "request failed" };
    }
  }
}
