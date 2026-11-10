import { uuidv7 } from "@rift/core";
import { createDatabase, markAppsNeedReauth, schema, withUser } from "@rift/db";
import { seedUser } from "@rift/db/testing";
import { findAlertMail } from "@rift/tools";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { logUserId } from "@rift/core";
import { ComposioApps, type ComposioExecutor } from "./composio.js";

/** The label → connection mapping, with a fake Composio: no network, no key. */
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

let priya = "";
const executed: Array<{ action: string; connectedAccountId: string }> = [];
const executor: ComposioExecutor = {
  async execute(action, body) {
    executed.push({ action, connectedAccountId: body.connectedAccountId });
    if (action === "GMAIL_GET_PROFILE")
      return {
        successful: true,
        data: {
          emailAddress:
            body.connectedAccountId === "ca_old" ? "Old@Example.com" : "new@example.com",
        },
      };
    if (action === "OUTLOOK_GET_PROFILE") return { successful: false, error: "unauthorised" };
    return { successful: true, data: { ok: body.connectedAccountId } };
  },
};
const apps = new ComposioApps(db, executor);

const row = (externalAccountId: string, toolkit: string, extra: Record<string, unknown> = {}) => ({
  id: uuidv7(),
  userId: priya,
  provider: "composio" as const,
  providerAccountId: externalAccountId,
  externalAccountId,
  toolkit,
  scopes: [],
  ...extra,
});

beforeAll(async () => {
  priya = await seedUser(inject("adminUrl"), "Priya");
  // One at a time, so they're connected in this order.
  for (const r of [
    row("ca_old", "gmail"),
    row("ca_new", "gmail"),
    row("ca_ms", "outlook"),
    row("ca_dead", "gmail", { status: "needs_reauth", email: "dead@example.com" }),
  ])
    await withUser(db, priya, (tx) => tx.insert(schema.connectedAccounts).values(r));
});

describe("ComposioApps (ADR-0019)", () => {
  it("labels accounts by address, looked up once from the app's profile", async () => {
    const accounts = await apps.accounts(priya, ["gmail", "outlook"]);
    // Our own row id comes along (profile sources are keyed on it), never Composio's.
    const id = expect.stringMatching(/^[0-9a-f-]{36}$/);
    expect(accounts).toEqual([
      { id, label: "old@example.com", provider: "google", toolkit: "gmail", sharing: "busy_free" },
      { id, label: "new@example.com", provider: "google", toolkit: "gmail", sharing: "busy_free" },
      {
        id,
        label: expect.stringMatching(/^Outlook account /),
        provider: "microsoft",
        toolkit: "outlook",
        sharing: "busy_free",
      },
    ]);
    expect(JSON.stringify(accounts)).not.toContain("ca_");
    executed.length = 0;
    await apps.accounts(priya, ["gmail"]);
    expect(executed).toEqual([]); // stored, not fetched again
  });

  it("runs on the connection the label names, the newest without one, never a broken one", async () => {
    executed.length = 0;
    expect(await apps.execute(priya, "GMAIL_FETCH_EMAILS", {}, "OLD@example.com")).toEqual({
      ok: true,
      data: { ok: "ca_old" },
    });
    expect(await apps.execute(priya, "GMAIL_FETCH_EMAILS", {})).toEqual({
      ok: true,
      data: { ok: "ca_new" },
    });
    expect(await apps.execute(priya, "GMAIL_FETCH_EMAILS", {}, "dead@example.com")).toMatchObject({
      ok: false,
      notConnected: true,
    });
    expect(await apps.execute(priya, "NOTION_SEARCH", {})).toMatchObject({ ok: false });
  });

  it("logs a failed action as metadata only: never the app's or the SDK's words", async () => {
    const logged: Array<Record<string, unknown>> = [];
    const secret = "Subject: your PIN is 4421";
    const failing: ComposioExecutor = {
      async execute(action) {
        if (action === "GMAIL_FETCH_EMAILS") return { successful: false, error: secret };
        throw Object.assign(new Error(`timeout ${secret}`), {
          name: "ComposioError",
          code: "TOOL_TIMEOUT",
        });
      },
    };
    const logs = new ComposioApps(db, failing, (e) => logged.push(e));
    await logs.execute(priya, "GMAIL_FETCH_EMAILS", {}, "old@example.com");
    await logs.execute(priya, "GMAIL_SEND_EMAIL", {}, "old@example.com");
    expect(logged).toEqual([
      {
        event: "app_action_failed",
        user: logUserId(priya),
        action: "GMAIL_FETCH_EMAILS",
        error: "app_returned_error",
      },
      {
        event: "app_action_failed",
        user: logUserId(priya),
        action: "GMAIL_SEND_EMAIL",
        error: "ComposioError:TOOL_TIMEOUT",
      },
    ]);
    expect(JSON.stringify(logged)).not.toContain("4421");
    expect(JSON.stringify(logged)).not.toContain(priya);
  });
});

// OT-061: Gmail connected with only profile and email (the Gmail box unticked) stayed `ok`, so
// every mail alert run called Gmail and failed, and nobody was told.
describe("a connection without the scope it exists for (OT-061)", () => {
  it("is never read by mail alerts and is reported until it is marked", async () => {
    const asha = await seedUser(inject("adminUrl"), "Asha Rao");
    const calls: string[] = [];
    const listed: string[] = [];
    const google: ComposioExecutor = {
      async execute(action) {
        calls.push(action);
        return { successful: false, error: "insufficient scope" };
      },
      async scopes(userId) {
        listed.push(userId);
        return new Map([
          ["ca_profile_only", ["openid", "https://www.googleapis.com/auth/userinfo.email"]],
          ["ca_full", ["openid", "https://mail.google.com/"]],
        ]);
      },
    };
    const scoped = new ComposioApps(db, google, () => undefined);
    const bad = { ...row("ca_profile_only", "gmail"), userId: asha };
    const good = { ...row("ca_full", "gmail"), userId: asha, email: "asha@example.com" };
    for (const r of [bad, good])
      await withUser(db, asha, (tx) => tx.insert(schema.connectedAccounts).values(r));
    const input = { userId: asha, turnId: uuidv7(), startedAt: new Date(), boxAwake: false };

    const first = await findAlertMail(db, scoped, input, new Date());
    expect(first.reconnect).toEqual([{ id: bad.id, toolkit: "gmail" }]);
    // The unscoped one is never called (not even its profile); the labelled one still is.
    expect(calls).toEqual(["GMAIL_FETCH_EMAILS"]);
    // Nothing changed here: the worker marks it with its message, in one transaction.
    const status = async () =>
      (
        await withUser(db, asha, (tx) =>
          tx
            .select({ status: schema.connectedAccounts.status })
            .from(schema.connectedAccounts)
            .where(eq(schema.connectedAccounts.id, bad.id)),
        )
      )[0]?.status;
    expect(await status()).toBe("ok");

    // Until the worker marks it, every run reports it again (a lost notice is retried).
    const again = await findAlertMail(db, scoped, { ...input, turnId: uuidv7() }, new Date());
    expect(again.reconnect).toEqual([{ id: bad.id, toolkit: "gmail" }]);

    // Marked: the next run reports nothing, calls only the working mailbox, and doesn't even
    // ask Composio (nothing working is unlabelled).
    expect(await withUser(db, asha, (tx) => markAppsNeedReauth(tx, [bad.id]))).toEqual([
      { id: bad.id, toolkit: "gmail" },
    ]);
    // Only once: a second mark moves nothing, so the worker can't tell the person twice.
    expect(await withUser(db, asha, (tx) => markAppsNeedReauth(tx, [bad.id]))).toEqual([]);
    calls.length = 0;
    listed.length = 0;
    const later = await findAlertMail(db, scoped, { ...input, turnId: uuidv7() }, new Date());
    expect(later.reconnect).toBeUndefined();
    expect(calls).toEqual(["GMAIL_FETCH_EMAILS"]);
    expect(listed).toEqual([]);
    expect(await status()).toBe("needs_reauth");
  });
});
