import { uuidv7 } from "@rift/core";
import { createDatabase, ensureMyHousehold, schema, weekItems, withUser } from "@rift/db";
import { seed, seedUser } from "@rift/db/testing";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { connectableApp } from "./apps";
import type { AppConnector } from "./composio";
import {
  listConnections,
  removeConnection,
  setConnectionSharing,
  settleNewConnection,
} from "./connections";

const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

/** A Composio stand-in: addresses per connection, and a record of deletions. */
function fakeConnector(addresses: Record<string, string>, failRemove = new Set<string>()) {
  const removed: string[] = [];
  const c: AppConnector = {
    start: async () => ({ kind: "connected", externalAccountId: "x" }),
    statuses: async () => new Map(),
    address: async (_u, id) => addresses[id] ?? null,
    remove: async (id) => {
      if (failRemove.has(id)) throw new Error("composio down");
      removed.push(id);
    },
  };
  return { c, removed };
}

let priya = "";
const insert = (externalAccountId: string, toolkit: string, extra: Record<string, unknown> = {}) =>
  withUser(db, priya, (tx) =>
    tx.insert(schema.connectedAccounts).values({
      id: uuidv7(),
      userId: priya,
      provider: "composio",
      providerAccountId: externalAccountId,
      externalAccountId,
      toolkit,
      scopes: [],
      ...extra,
    }),
  );

beforeAll(async () => {
  priya = await seedUser(inject("adminUrl"), "Priya");
  await insert("ca_gmail", "gmail");
  await insert("ca_cal", "googlecalendar");
  await insert("ca_outlook", "outlook", {
    email: "priya@work.example.org",
    status: "needs_reauth",
  });
  await insert("ca_teams", "microsoft_teams", { email: "priya@work.example.org" });
});

describe("Connections page data (ADR-0019 as built)", () => {
  it("groups each address's apps with status and sharing, labelling unknown addresses", async () => {
    const { c } = fakeConnector({ ca_gmail: "priya@example.com", ca_cal: "Priya@Example.com" });
    expect(await listConnections(db, c, priya)).toEqual([
      {
        account: "priya@example.com",
        provider: "Google",
        apps: [
          { toolkit: "gmail", name: "Gmail", status: "ok" },
          { toolkit: "googlecalendar", name: "Google Calendar", status: "ok" },
        ],
        status: "ok",
        sharing: "busy_free",
      },
      {
        account: "priya@work.example.org",
        provider: "Microsoft",
        apps: [
          { toolkit: "outlook", name: "Outlook", status: "needs_reauth" },
          { toolkit: "microsoft_teams", name: "Teams", status: "ok" },
        ],
        status: "needs_reauth",
        sharing: "busy_free",
      },
    ]);
  });

  it("sets what the family sees for every app on an address", async () => {
    expect(await setConnectionSharing(db, priya, "priya@work.example.org", "family_items")).toBe(
      true,
    );
    const { c } = fakeConnector({});
    const work = (await listConnections(db, c, priya)).find(
      (x) => x.account === "priya@work.example.org",
    );
    expect(work?.sharing).toBe("family_items");
    expect(await setConnectionSharing(db, priya, "nobody@example.com", "family_items")).toBe(false);
  });

  it("a reconnect retires the older connection for the same address and app", async () => {
    await insert("ca_outlook_2", "outlook");
    const { c, removed } = fakeConnector({ ca_outlook_2: "priya@work.example.org" });
    expect(await settleNewConnection(db, c, priya, "outlook", "ca_outlook_2")).toBe(
      "priya@work.example.org",
    );
    expect(removed).toEqual(["ca_outlook"]);
    const work = (await listConnections(db, c, priya)).find(
      (x) => x.account === "priya@work.example.org",
    );
    expect(work).toMatchObject({ status: "ok", sharing: "family_items" });
  });

  it("removes an account at Composio and here, keeping what Composio couldn't delete", async () => {
    const { c, removed } = fakeConnector({}, new Set(["ca_teams"]));
    expect(await removeConnection(db, c, priya, "Priya@Work.Example.org")).toEqual({
      removed: 1,
      failed: 1,
    });
    expect(removed).toEqual(["ca_outlook_2"]);
    const left = await listConnections(db, c, priya);
    expect(left.map((x) => [x.account, x.apps.map((a) => a.toolkit)])).toEqual([
      ["priya@example.com", ["gmail", "googlecalendar"]],
      ["priya@work.example.org", ["microsoft_teams"]],
    ]);
  });

  it("clears Family Week items from a removed calendar at once, even if Teams stays", async () => {
    const lena = await seedUser(inject("adminUrl"), "Lena");
    const household = await withUser(db, lena, (tx) => ensureMyHousehold(tx));
    const add = (id: string, toolkit: string) =>
      withUser(db, lena, (tx) =>
        tx.insert(schema.connectedAccounts).values({
          id: uuidv7(),
          userId: lena,
          provider: "composio",
          providerAccountId: id,
          externalAccountId: id,
          toolkit,
          email: "lena@work.example.org",
          scopes: [],
        }),
      );
    await add("ca_lena_cal", "outlook");
    await add("ca_lena_teams", "microsoft_teams");
    await seed(inject("adminUrl"), [
      [
        "insert into app.week_items (id, household_id, source_user_id, toolkit, account, external_id, title, starts_at, ends_at) values ($1, $2, $3, 'outlook', 'lena@work.example.org', 'e1', 'Swim', now(), now() + interval '1 hour')",
        [uuidv7(), household, lena],
      ],
    ]);
    const items = () =>
      withUser(db, lena, (tx) =>
        weekItems(tx, new Date(Date.now() - 864e5), new Date(Date.now() + 864e5)),
      );
    expect(await items()).toHaveLength(1);
    const { c } = fakeConnector({}, new Set(["ca_lena_teams"]));
    expect(await removeConnection(db, c, lena, "lena@work.example.org")).toEqual({
      removed: 1,
      failed: 1,
    });
    expect(await items()).toEqual([]);
  });

  it("lets chat links connect Teams before the portal lists it", () => {
    expect(connectableApp("teams")).toBeNull();
    expect(connectableApp("teams", { fromChat: true })?.toolkit).toBe("microsoft_teams");
  });
});
