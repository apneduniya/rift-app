import { uuidv7 } from "@rift/core";
import { createDatabase, schema, withUser } from "@rift/db";
import { seedUser } from "@rift/db/testing";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { ComposioApps, type ComposioExecutor, errorKind } from "./composio.js";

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
        userId: priya,
        action: "GMAIL_FETCH_EMAILS",
        error: "app_returned_error",
      },
      {
        event: "app_action_failed",
        userId: priya,
        action: "GMAIL_SEND_EMAIL",
        error: "ComposioError:TOOL_TIMEOUT",
      },
    ]);
    expect(JSON.stringify(logged)).not.toContain("4421");
    // A code that isn't a plain token is left out.
    expect(errorKind(Object.assign(new Error("x"), { code: "a b" }))).toBe("Error");
    expect(errorKind("nope")).toBe("unknown");
  });
});
