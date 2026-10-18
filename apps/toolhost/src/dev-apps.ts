import { accountLabel, APP_TOOLKITS } from "@rift/core";
import { appAccounts, type Database, withUser } from "@rift/db";
import type { AppAccount, AppResult, AppsClient } from "@rift/tools";

/**
 * Development only (TOOLHOST_DEV_FAKE_APPS=1, never with RIFT_ENV=production): the portal's
 * fake-connected accounts, with every action "succeeding" and nothing sent anywhere. Pairs with
 * the portal's RIFT_DEV_FAKE_APPS so approvals and undo can be tried end to end locally.
 */
export class DevFakeApps implements AppsClient {
  private n = 0;

  constructor(private readonly db: Database) {}

  async accounts(userId: string, toolkits: readonly string[]): Promise<AppAccount[]> {
    const rows = await withUser(this.db, userId, (tx) => appAccounts(tx, toolkits));
    return rows
      .filter((r) => r.status === "ok")
      .map((r) => ({
        id: r.id,
        label: accountLabel(r),
        provider: APP_TOOLKITS[r.toolkit]?.provider === "microsoft" ? "microsoft" : "google",
        toolkit: r.toolkit,
        sharing: r.sharing,
      }));
  }

  async execute(): Promise<AppResult> {
    this.n += 1;
    return { ok: true, data: { id: `dev-${this.n}` } };
  }
}
