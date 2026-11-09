import { uuidv7 } from "@rift/core";
import {
  createDatabase,
  ensureMyHousehold,
  fileSchoolItems,
  finishSchoolMail,
  noteSchoolMail,
  profileCandidateViews,
  queueProfileScan,
  schema,
  schoolItems,
  schoolMailSource,
  storeProfileItems,
  storeWeekAccount,
  weekItems,
  withUser,
} from "@rift/db";
import { seed, seedUser } from "@rift/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { connectableApp } from "./apps";
import type { AppConnector, LiveAccount } from "./composio";
import {
  listConnections,
  myPlans,
  removeConnection,
  setConnectionSharing,
  setPreferredPlan,
  settleNewConnection,
  storedItemCount,
} from "./connections";

const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

/** A Composio stand-in: addresses per connection, and a record of deletions. */
function fakeConnector(
  addresses: Record<string, string>,
  failRemove = new Set<string>(),
  live = new Map<string, LiveAccount>(),
) {
  const removed: string[] = [];
  const c: AppConnector = {
    start: async () => ({ kind: "connected", externalAccountId: "x" }),
    statuses: async () => live,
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

/** A profile scan's child found in one mail, read under the connection's stand-in label. */
const child = (key: string, name: string, accountId: string, sourceId: string) => ({
  id: uuidv7(),
  kind: "child" as const,
  key,
  details: { kind: "child", name },
  sources: [
    {
      account: `Gmail account ${accountId.slice(-4)}`,
      accountId,
      type: "mail" as const,
      id: sourceId,
      at: null,
      quote: null,
    },
  ],
});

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

  it("sets sharing for an account with no known address, by the label it is listed under", async () => {
    await insert("ca_noaddr_9z9z", "gmail");
    const { c } = fakeConnector({});
    const row = (await listConnections(db, c, priya)).find((x) => x.account.startsWith("Gmail"));
    expect(row?.sharing).toBe("busy_free");
    expect(await setConnectionSharing(db, priya, row?.account ?? "", "family_items")).toBe(true);
    const after = (await listConnections(db, c, priya)).find((x) => x.account === row?.account);
    expect(after?.sharing).toBe("family_items");
    await withUser(db, priya, (tx) =>
      tx
        .delete(schema.connectedAccounts)
        .where(eq(schema.connectedAccounts.providerAccountId, "ca_noaddr_9z9z")),
    );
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

  it("a reconnect also retires an older connection of that app that never had an address (no scope)", async () => {
    // Staging, 2026-11-09: Gmail recorded before the scope check, never labelled, now needs_reauth.
    const ravi = await seedUser(inject("adminUrl"), "Ravi");
    for (const [id, extra] of [
      ["ca_gmail_noscope", { status: "needs_reauth" as const }],
      ["ca_gmail_expired", { status: "needs_reauth" as const }],
      ["ca_gmail_fixed", {}],
    ] as const)
      await withUser(db, ravi, (tx) =>
        tx.insert(schema.connectedAccounts).values({
          id: uuidv7(),
          userId: ravi,
          provider: "composio",
          providerAccountId: id,
          externalAccountId: id,
          toolkit: "gmail",
          scopes: [],
          ...extra,
        }),
      );
    // Composio: the first lacks its scope; the second is another mailbox whose token expired
    // (its address lookup failed once), which a reconnect of this address must leave alone.
    const live = new Map<string, LiveAccount>([
      ["ca_gmail_noscope", { toolkit: "gmail", status: "needs_reauth", missingScope: true }],
      ["ca_gmail_expired", { toolkit: "gmail", status: "needs_reauth" }],
    ]);
    const { c, removed } = fakeConnector({ ca_gmail_fixed: "ravi@example.com" }, new Set(), live);
    expect(await settleNewConnection(db, c, ravi, "gmail", "ca_gmail_fixed")).toBe(
      "ravi@example.com",
    );
    expect(removed).toEqual(["ca_gmail_noscope"]);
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

  it("deletes profile sources read before the address was known, and after a reconnect", async () => {
    const maya = await seedUser(inject("adminUrl"), "Maya");
    const connect = async (externalAccountId: string) => {
      const id = uuidv7();
      await withUser(db, maya, (tx) =>
        tx.insert(schema.connectedAccounts).values({
          id,
          userId: maya,
          provider: "composio",
          providerAccountId: externalAccountId,
          externalAccountId,
          toolkit: "gmail",
          scopes: [],
        }),
      );
      return id;
    };
    const home = await connect("ca_maya_home");
    const work = await connect("ca_maya_work");
    // The scan read both before their addresses were known: sources carry the stand-in labels.
    const scanId = await withUser(db, maya, (tx) =>
      queueProfileScan(tx, { id: uuidv7(), userId: maya }),
    );
    await withUser(db, maya, (tx) =>
      storeProfileItems(tx, {
        userId: maya,
        scanId,
        items: [
          child("child:aarav", "Aarav", home, "g-1"),
          child("child:ethan", "Ethan", work, "g-2"),
        ],
      }),
    );
    // Later the Connections page learns the addresses; the work mail is then reconnected.
    const { c } = fakeConnector({
      ca_maya_home: "maya@example.com",
      ca_maya_work: "maya@work.example.org",
      ca_maya_work_2: "maya@work.example.org",
    });
    await listConnections(db, c, maya);
    await connect("ca_maya_work_2");
    await settleNewConnection(db, c, maya, "gmail", "ca_maya_work_2");

    const kinds = async () =>
      (await withUser(db, maya, (tx) => profileCandidateViews(tx, scanId))).map(
        (v) => (v.details as { name: string }).name,
      );
    expect(await storedItemCount(db, maya, "maya@example.com")).toBe(1);
    expect(await removeConnection(db, c, maya, "maya@example.com")).toEqual({
      removed: 1,
      failed: 0,
    });
    expect(await kinds()).toEqual(["Ethan"]);
    expect(await storedItemCount(db, maya, "maya@work.example.org")).toBe(1);
    await removeConnection(db, c, maya, "maya@work.example.org");
    expect(await kinds()).toEqual([]);
  });

  it("deletes Family Week items read before the address was known, and after a reconnect", async () => {
    const noor = await seedUser(inject("adminUrl"), "Noor");
    await withUser(db, noor, (tx) => ensureMyHousehold(tx));
    const connect = async (externalAccountId: string) => {
      const id = uuidv7();
      await withUser(db, noor, (tx) =>
        tx.insert(schema.connectedAccounts).values({
          id,
          userId: noor,
          provider: "composio",
          providerAccountId: externalAccountId,
          externalAccountId,
          toolkit: "googlecalendar",
          scopes: [],
        }),
      );
      return id;
    };
    const day = 864e5;
    const read = (id: string, label: string, events: string[]) =>
      withUser(db, noor, (tx) =>
        storeWeekAccount(tx, {
          toolkit: "googlecalendar",
          account: label,
          connectionId: id,
          from: new Date(Date.now() - day),
          to: new Date(Date.now() + 8 * day),
          ok: true,
          events: events.map((e, i) => ({
            id: e,
            title: e,
            location: null,
            startsAt: new Date(Date.now() + (i + 1) * 36e5),
            endsAt: new Date(Date.now() + (i + 2) * 36e5),
            allDay: false,
          })),
        }),
      );
    const home = await connect("ca_noor_home");
    const work = await connect("ca_noor_work");
    // Family Week read both before their addresses were known: items carry the stand-in labels.
    await read(home, `Google Calendar account ${home.slice(-4)}`, ["Swim"]);
    await read(work, `Google Calendar account ${work.slice(-4)}`, ["Standup", "Review"]);
    // Later the Connections page learns the addresses; the work calendar is then reconnected.
    const { c } = fakeConnector({
      ca_noor_home: "noor@example.com",
      ca_noor_work: "noor@work.example.org",
      ca_noor_work_2: "noor@work.example.org",
    });
    await listConnections(db, c, noor);
    await connect("ca_noor_work_2");
    await settleNewConnection(db, c, noor, "googlecalendar", "ca_noor_work_2");

    const titles = async () =>
      (
        await withUser(db, noor, (tx) =>
          weekItems(tx, new Date(Date.now() - day), new Date(Date.now() + day)),
        )
      ).map((i) => i.title);
    expect(await storedItemCount(db, noor, "noor@example.com")).toBe(1);
    expect(await removeConnection(db, c, noor, "noor@example.com")).toEqual({
      removed: 1,
      failed: 0,
    });
    expect(await titles()).toEqual(["Standup", "Review"]);
    expect(await storedItemCount(db, noor, "noor@work.example.org")).toBe(2);
    await removeConnection(db, c, noor, "noor@work.example.org");
    expect(await titles()).toEqual([]);
  });

  it("deletes School items from mail read before the address was known, and after a reconnect", async () => {
    const sara = await seedUser(inject("adminUrl"), "Sara");
    const household = await withUser(db, sara, (tx) => ensureMyHousehold(tx));
    const kid = uuidv7();
    await seed(inject("adminUrl"), [
      [
        "insert into app.household_members (id, household_id, role, display_name, colour) values ($1, $2, 'child_profile', 'Leo', 'gold')",
        [kid, household],
      ],
    ]);
    const connect = async (externalAccountId: string) => {
      const id = uuidv7();
      await withUser(db, sara, (tx) =>
        tx.insert(schema.connectedAccounts).values({
          id,
          userId: sara,
          provider: "composio",
          providerAccountId: externalAccountId,
          externalAccountId,
          toolkit: "gmail",
          sharing: "family_items",
          scopes: [],
        }),
      );
      return id;
    };
    // One school email read from a mailbox under its stand-in label, with one item filed from it.
    const readMail = async (connectionId: string, messageId: string, title: string) => {
      const run = uuidv7();
      await withUser(db, sara, async (tx) => {
        await noteSchoolMail(
          tx,
          run,
          [
            {
              toolkit: "gmail",
              account: `Gmail account ${connectionId.slice(-4)}`,
              connectionId,
              messageId,
              label: "School email",
              link: null,
              receivedAt: new Date(),
            },
          ],
          5,
        );
        const source = await schoolMailSource(tx, run, "m1");
        await fileSchoolItems(tx, {
          childMemberId: kid,
          sourceKind: "mail",
          sourceId: source?.id ?? "",
          label: "School email",
          link: null,
          items: [{ externalId: messageId, kind: "form", title, dueAt: null, status: "due" }],
        });
        await finishSchoolMail(tx, run, true);
      });
    };
    const home = await connect("ca_sara_home");
    const work = await connect("ca_sara_work");
    await readMail(home, "h-1", "Trip form");
    await readMail(work, "w-1", "Sports day");
    const { c } = fakeConnector({
      ca_sara_home: "sara@example.com",
      ca_sara_work: "sara@work.example.org",
      ca_sara_work_2: "sara@work.example.org",
    });
    await listConnections(db, c, sara);
    await connect("ca_sara_work_2");
    await settleNewConnection(db, c, sara, "gmail", "ca_sara_work_2");

    const titles = async () =>
      (await withUser(db, sara, (tx) => schoolItems(tx, kid))).map((i) => i.title).toSorted();
    expect(await titles()).toEqual(["Sports day", "Trip form"]);
    expect(await storedItemCount(db, sara, "sara@example.com")).toBe(1);
    await removeConnection(db, c, sara, "sara@example.com");
    expect(await titles()).toEqual(["Sports day"]);
    expect(await storedItemCount(db, sara, "sara@work.example.org")).toBe(1);
    await removeConnection(db, c, sara, "sara@work.example.org");
    expect(await titles()).toEqual([]);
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

describe("two AI plans of one's own (ADR-0005)", () => {
  it("goes first with the one connected first until the person picks the other", async () => {
    const mei = await seedUser(inject("adminUrl"), "Mei");
    await seed(inject("adminUrl"), [
      [
        "insert into app.ai_plans (id, owner_user_id, provider, plan_type, status, created_at) values ($1, $3, 'codex', 'plus', 'connected', now() - interval '1 day'), ($2, $3, 'claude', 'max', 'signed_out', now())",
        [uuidv7(), uuidv7(), mei],
      ],
    ]);
    const firsts = async () =>
      (await myPlans(db, mei)).map((p) => `${p.provider}:${p.status}${p.first ? ":first" : ""}`);
    expect(await firsts()).toEqual(["codex:connected:first", "claude:signed_out"]);
    // A signed-out plan can't be picked.
    expect(await setPreferredPlan(db, mei, "claude")).toBe(false);
    await seed(inject("adminUrl"), [
      ["update app.ai_plans set status = 'connected' where owner_user_id = $1", [mei]],
    ]);
    expect(await setPreferredPlan(db, mei, "claude")).toBe(true);
    expect(await firsts()).toEqual(["codex:connected", "claude:connected:first"]);
    expect(await setPreferredPlan(db, mei, "codex")).toBe(true);
    expect(await firsts()).toEqual(["codex:connected:first", "claude:connected"]);
  });
});
