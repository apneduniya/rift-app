import { uuidv7 } from "@rift/core";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createDatabase } from "./client.js";
import {
  appAccounts,
  deleteAppAccounts,
  setAccountEmail,
  setAccountSharing,
} from "./app-accounts.js";
import { choosePlanProvider } from "./accounts-dal.js";
import { withUser } from "./dal.js";
import { aiPlans, connectedAccounts } from "./schema/index.js";
import { pgErrorOf, seed, seedUser } from "./test/fixtures.js";

const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

let priya = "";
let arjun = "";
let ravi = "";
let home = "";

beforeAll(async () => {
  priya = await seedUser(adminUrl, "Priya");
  arjun = await seedUser(adminUrl, "Arjun");
  ravi = await seedUser(adminUrl, "Ravi");
  home = uuidv7();
  await seed(adminUrl, [
    ["insert into app.households (id) values ($1)", [home]],
    [
      "insert into app.household_members (id, household_id, user_id, role) values (uuidv7(), $1, $2, 'admin'), (uuidv7(), $1, $3, 'co_admin')",
      [home, priya, arjun],
    ],
  ]);
});

function account(userId: string, envelope: string | null) {
  return {
    id: uuidv7(),
    userId,
    provider: "google" as const,
    providerAccountId: uuidv7(),
    email: "priya@example.com",
    scopes: ["openid", "email"],
    refreshTokenEnvelope: envelope,
  };
}

describe("connected accounts (ADR-0009)", () => {
  it("are visible only to their owner", async () => {
    const row = account(priya, null);
    await withUser(db, priya, (tx) => tx.insert(connectedAccounts).values(row));
    expect(
      await withUser(db, arjun, (tx) =>
        tx.select().from(connectedAccounts).where(eq(connectedAccounts.id, row.id)),
      ),
    ).toEqual([]);
  });

  it("refuse a token that isn't an encrypted envelope", async () => {
    expect(
      await pgErrorOf(
        withUser(db, priya, (tx) =>
          tx.insert(connectedAccounts).values(account(priya, "1//plain-refresh-token")),
        ),
      ),
    ).toMatch(/connected_accounts_envelope_shape/);
    await withUser(db, priya, (tx) =>
      tx.insert(connectedAccounts).values(account(priya, '{"v":1,"k":"dev-local"}')),
    );
  });
});

const composio = (userId: string, extra: Record<string, unknown> = {}) => ({
  id: uuidv7(),
  userId,
  provider: "composio" as const,
  providerAccountId: `ca_${uuidv7()}`,
  externalAccountId: `ca_${uuidv7()}`,
  toolkit: "googlecalendar",
  scopes: [],
  ...extra,
});

describe("apps connected through Composio (ADR-0019)", () => {
  it("store only the toolkit and Composio's account id, for their owner", async () => {
    const row = composio(priya);
    await withUser(db, priya, (tx) => tx.insert(connectedAccounts).values(row));
    const [mine] = await withUser(db, priya, (tx) =>
      tx.select().from(connectedAccounts).where(eq(connectedAccounts.id, row.id)),
    );
    expect(mine).toMatchObject({
      toolkit: "googlecalendar",
      email: null,
      refreshTokenEnvelope: null,
    });
    expect(
      await withUser(db, arjun, (tx) =>
        tx.select().from(connectedAccounts).where(eq(connectedAccounts.id, row.id)),
      ),
    ).toEqual([]);
  });

  it("refuse a token, or a row without toolkit and account id", async () => {
    expect(
      await pgErrorOf(
        withUser(db, priya, (tx) =>
          tx
            .insert(connectedAccounts)
            .values(composio(priya, { refreshTokenEnvelope: '{"v":1,"k":"x"}' })),
        ),
      ),
    ).toMatch(/connected_accounts_composio_shape/);
    expect(
      await pgErrorOf(
        withUser(db, priya, (tx) =>
          tx.insert(connectedAccounts).values(composio(priya, { toolkit: null })),
        ),
      ),
    ).toMatch(/connected_accounts_composio_shape/);
  });
});

describe("several accounts, labels and sharing (ADR-0019 as built)", () => {
  it("label a connection once, default to busy/free and share the choice across an address", async () => {
    const mail = composio(ravi, { toolkit: "gmail" });
    const cal = composio(ravi, { toolkit: "googlecalendar" });
    await withUser(db, ravi, (tx) => tx.insert(connectedAccounts).values([mail, cal]));
    await withUser(db, ravi, (tx) => setAccountEmail(tx, mail.id, " Ravi@Example.com "));
    // A label is only filled once, never silently replaced.
    await withUser(db, ravi, (tx) => setAccountEmail(tx, mail.id, "other@example.com"));
    expect(
      await withUser(db, ravi, (tx) => setAccountSharing(tx, "ravi@example.com", "family_items")),
    ).toBe(1);
    await withUser(db, ravi, (tx) => setAccountEmail(tx, cal.id, "ravi@example.com"));
    const rows = await withUser(db, ravi, (tx) => appAccounts(tx, ["gmail", "googlecalendar"]));
    // Both rows were inserted in the same millisecond, so their order is not defined.
    expect(rows.map((r) => [r.toolkit, r.email, r.sharing]).toSorted()).toEqual([
      ["gmail", "ravi@example.com", "family_items"],
      ["googlecalendar", "ravi@example.com", "family_items"],
    ]);
  });

  it("keep labels, sharing and removal to the owner", async () => {
    const row = composio(priya, { toolkit: "outlook", email: "priya@example.com" });
    await withUser(db, priya, (tx) => tx.insert(connectedAccounts).values(row));
    const [fresh] = await withUser(db, priya, (tx) =>
      tx.select().from(connectedAccounts).where(eq(connectedAccounts.id, row.id)),
    );
    expect(fresh?.sharing).toBe("busy_free");
    expect(
      await withUser(db, arjun, (tx) => setAccountSharing(tx, "priya@example.com", "family_items")),
    ).toBe(0);
    expect(await withUser(db, arjun, (tx) => deleteAppAccounts(tx, [row.id]))).toBe(0);
    expect(await withUser(db, arjun, (tx) => appAccounts(tx))).toEqual([]);
    expect(await withUser(db, priya, (tx) => deleteAppAccounts(tx, [row.id]))).toBe(1);
  });

  it("refuse an unknown sharing choice", async () => {
    expect(
      await pgErrorOf(
        withUser(db, priya, (tx) =>
          tx
            .insert(connectedAccounts)
            .values(composio(priya, { sharing: "everything" as "busy_free" })),
        ),
      ),
    ).toMatch(/account_sharing|invalid input value/);
  });
});

async function plan(owner: string, shared: boolean, provider: "claude" | "codex"): Promise<string> {
  const id = uuidv7();
  await withUser(db, owner, (tx) =>
    tx.insert(aiPlans).values({
      id,
      ownerUserId: owner,
      householdId: shared ? home : null,
      provider,
      sharedWithHousehold: shared,
    }),
  );
  return id;
}
/** The provider `user`'s next turn runs on (the one selection rule). */
const pick = (user: string, ownOnly = false) =>
  withUser(db, user, (tx) => choosePlanProvider(tx, user, { ownOnly }));

const seen = (userId: string, id: string) =>
  withUser(db, userId, (tx) =>
    tx.select({ id: aiPlans.id }).from(aiPlans).where(eq(aiPlans.id, id)),
  );

describe("AI plans (ADR-0005)", () => {
  it("shows a shared plan to the household, not to others", async () => {
    const id = await plan(priya, true, "claude");
    expect(await seen(arjun, id)).toHaveLength(1);
    expect(await seen(ravi, id)).toEqual([]);
  });

  it("keeps a personal plan to its owner", async () => {
    const id = await plan(arjun, false, "codex");
    expect(await seen(priya, id)).toEqual([]);
  });

  it("lets only the owner change a shared plan", async () => {
    const [shared] = await withUser(db, priya, (tx) =>
      tx.select().from(aiPlans).where(eq(aiPlans.ownerUserId, priya)),
    );
    expect(shared).toBeDefined();
    await withUser(db, arjun, (tx) =>
      tx
        .update(aiPlans)
        .set({ sharedWithHousehold: false, householdId: null })
        .where(eq(aiPlans.id, shared?.id ?? "")),
    );
    expect(await seen(arjun, shared?.id ?? "")).toHaveLength(1);
  });

  it("allows one live plan per provider per person", async () => {
    expect(await pgErrorOf(plan(priya, false, "claude"))).toMatch(
      /ai_plans_one_live_per_provider_uq|duplicate key/,
    );
  });

  it("picks one plan per turn: own first, not at its limit, preferred, then connected first", async () => {
    const mei = await seedUser(adminUrl, "Mei");
    const kid = await seedUser(adminUrl, "Kid");
    const fam = uuidv7();
    const [claude, codex] = [uuidv7(), uuidv7()];
    await seed(adminUrl, [
      ["insert into app.households (id) values ($1)", [fam]],
      [
        "insert into app.household_members (id, household_id, user_id, role) values (uuidv7(), $1, $2, 'admin'), (uuidv7(), $1, $3, 'child')",
        [fam, mei, kid],
      ],
      [
        "insert into app.ai_plans (id, owner_user_id, household_id, provider, status, shared_with_household, created_at) values ($1, $3, $4, 'codex', 'connected', true, now() - interval '1 day'), ($2, $3, null, 'claude', 'connected', false, now())",
        [codex, claude, mei, fam],
      ],
    ]);
    expect(await pick(mei)).toBe("codex"); // connected first
    await seed(adminUrl, [["update app.ai_plans set preferred = true where id = $1", [claude]]]);
    expect(await pick(mei)).toBe("claude"); // her pick
    await seed(adminUrl, [
      ["update app.ai_plans set limited_until = now() + interval '1 hour' where id = $1", [claude]],
    ]);
    expect(await pick(mei)).toBe("codex"); // at its limit: the other one
    await seed(adminUrl, [
      ["update app.ai_plans set status = 'signed_out' where id = $1", [codex]],
    ]);
    expect(await pick(mei)).toBe("claude"); // the only one left, limit or not
    // The child: no plan of his own, so the shared one; none with ownOnly.
    await seed(adminUrl, [["update app.ai_plans set status = 'connected' where id = $1", [codex]]]);
    expect(await pick(kid)).toBe("codex");
    expect(await pick(kid, true)).toBeNull();
  });

  it("can't be shared without a household", async () => {
    expect(
      await pgErrorOf(
        withUser(db, ravi, (tx) =>
          tx.insert(aiPlans).values({
            id: uuidv7(),
            ownerUserId: ravi,
            provider: "claude",
            sharedWithHousehold: true,
          }),
        ),
      ),
    ).toMatch(/ai_plans_shared_needs_household/);
  });
});
