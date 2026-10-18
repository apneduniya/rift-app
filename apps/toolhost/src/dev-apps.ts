import { accountLabel, APP_TOOLKITS } from "@rift/core";
import { appAccounts, type Database, withUser } from "@rift/db";
import type { AppAccount, AppResult, AppsClient } from "@rift/tools";
import { readFileSync } from "node:fs";
import { extraFixtureMails, fixtureEvents, fixtureMail } from "./dev-fixtures.js";

/**
 * Development only (TOOLHOST_DEV_FAKE_APPS=1, never with RIFT_ENV=production): the portal's
 * fake-connected accounts, with every action "succeeding" and nothing sent anywhere. Pairs with
 * the portal's RIFT_DEV_FAKE_APPS so approvals and undo can be tried end to end locally. Gmail and
 * Google Calendar reads answer with a fictional family's mail and events (dev-fixtures.ts), so the
 * profile scan, Family Week and School mail have something to show.
 */
export class DevFakeApps implements AppsClient {
  private n = 0;

  constructor(
    private readonly db: Database,
    private readonly now: () => Date = () => new Date(),
    private readonly extraMailsFile: string | undefined = process.env["TOOLHOST_DEV_FIXTURE_MAILS"],
  ) {}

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

  async execute(
    _userId: string,
    action: string,
    args: Record<string, unknown>,
  ): Promise<AppResult> {
    if (action === "GMAIL_FETCH_EMAILS") {
      const extra = extraFixtureMails(this.extraMailsFile, (p) => readFileSync(p, "utf8"));
      return { ok: true, data: fixtureMail(args, this.now(), extra) };
    }
    if (action === "GOOGLECALENDAR_EVENTS_LIST")
      return { ok: true, data: fixtureEvents(args, this.now()) };
    this.n += 1;
    return { ok: true, data: { id: `dev-${this.n}` } };
  }
}
