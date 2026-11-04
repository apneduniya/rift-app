import { uuidv7 } from "@rift/core";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, inject, it } from "vitest";
import { createDatabase } from "./client.js";
import { withSystem, withUser } from "./dal.js";
import {
  auditEvents,
  channelIdentities,
  households,
  householdMembers,
  lists,
  users,
} from "./schema/index.js";
import { pgErrorOf, seed, seedUser } from "./test/fixtures.js";

const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

describe("row-level security (ADR-0007)", () => {
  it("shows a user only their own row", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    const arjun = await seedUser(adminUrl, "Arjun");
    const rows = await withUser(db, priya, (tx) => tx.select().from(users));
    expect(rows.map((r) => r.id)).toContain(priya);
    expect(rows.map((r) => r.id)).not.toContain(arjun);
  });

  it("shows nothing without a user context", async () => {
    await seedUser(adminUrl, "Meera");
    const rows = await withSystem(db, (tx) => tx.select().from(users));
    expect(rows).toEqual([]);
  });

  it("does not leak the user context to the next transaction on the same connection", async () => {
    const { db: single, pool: one } = createDatabase(inject("appUrl"), 1);
    const priya = await seedUser(adminUrl, "Priya");
    await withUser(single, priya, (tx) => tx.select().from(users));
    const after = await withSystem(single, (tx) => tx.select().from(users));
    await one.end();
    expect(after).toEqual([]);
  });

  it("cannot update another user's row", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    const arjun = await seedUser(adminUrl, "Arjun");
    await withUser(db, priya, (tx) =>
      tx.update(users).set({ displayName: "hacked" }).where(eq(users.id, arjun)),
    );
    const [row] = await withUser(db, arjun, (tx) =>
      tx.select().from(users).where(eq(users.id, arjun)),
    );
    expect(row?.displayName).toBe("Arjun");
  });

  it("cannot create a user row for someone else", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    expect(
      await pgErrorOf(
        withUser(db, priya, (tx) => tx.insert(users).values({ id: uuidv7(), displayName: "x" })),
      ),
    ).toMatch(/row-level security/);
  });

  it("shares a household with its members only", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    const arjun = await seedUser(adminUrl, "Arjun");
    const ravi = await seedUser(adminUrl, "Ravi");
    const home = uuidv7();
    await seed(adminUrl, [
      ["insert into app.households (id, name) values ($1, 'Shah home')", [home]],
      [
        "insert into app.household_members (id, household_id, user_id, role) values (uuidv7(), $1, $2, 'admin'), (uuidv7(), $1, $3, 'co_admin')",
        [home, priya, arjun],
      ],
    ]);
    const seenByArjun = await withUser(db, arjun, (tx) => tx.select().from(householdMembers));
    expect(seenByArjun.map((m) => m.userId).toSorted()).toEqual([priya, arjun].toSorted());
    const seenByRavi = await withUser(db, ravi, (tx) =>
      tx.select().from(households).where(eq(households.id, home)),
    );
    expect(seenByRavi).toEqual([]);
  });

  it("shows a user only their own channel identities", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    const arjun = await seedUser(adminUrl, "Arjun");
    await seed(adminUrl, [
      [
        "insert into app.channel_identities (id, user_id, channel, external_id, verified_at) values ($1, $2, 'whatsapp', $3, now())",
        [uuidv7(), arjun, `+999${Math.floor(Math.random() * 1e9)}`],
      ],
    ]);
    const rows = await withUser(db, priya, (tx) =>
      tx.select().from(channelIdentities).where(eq(channelIdentities.userId, arjun)),
    );
    expect(rows).toEqual([]);
  });

  it("lets an owner move a list only between no family and their own (OT-001)", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    const ravi = await seedUser(adminUrl, "Ravi");
    const [mine, theirs, list] = [uuidv7(), uuidv7(), uuidv7()];
    await seed(adminUrl, [
      [
        "insert into app.households (id, name) values ($1, 'Shah home'), ($2, 'Rao home')",
        [mine, theirs],
      ],
      [
        "insert into app.household_members (id, household_id, user_id, role) values (uuidv7(), $1, $2, 'admin'), (uuidv7(), $3, $4, 'admin')",
        [mine, priya, theirs, ravi],
      ],
    ]);
    await withUser(db, priya, (tx) =>
      tx.insert(lists).values({ id: list, userId: priya, householdId: mine, name: "Groceries" }),
    );
    const move = (householdId: string | null) =>
      withUser(db, priya, (tx) => tx.update(lists).set({ householdId }).where(eq(lists.id, list)));

    expect(await pgErrorOf(move(theirs))).toMatch(/row-level security/);
    const seenByRavi = await withUser(db, ravi, (tx) =>
      tx.select().from(lists).where(eq(lists.id, list)),
    );
    expect(seenByRavi).toEqual([]);

    await move(null);
    await move(mine);
    const [row] = await withUser(db, priya, (tx) =>
      tx.select().from(lists).where(eq(lists.id, list)),
    );
    expect(row?.householdId).toBe(mine);
  });

  it("keeps the audit log append-only and per user", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    const arjun = await seedUser(adminUrl, "Arjun");
    await withUser(db, priya, (tx) =>
      tx
        .insert(auditEvents)
        .values({ id: uuidv7(), userId: priya, actor: "user", type: "consent.google" }),
    );
    expect(
      await pgErrorOf(
        withUser(db, priya, (tx) =>
          tx.insert(auditEvents).values({ id: uuidv7(), userId: arjun, actor: "user", type: "x" }),
        ),
      ),
    ).toMatch(/row-level security/);
    expect(
      await pgErrorOf(
        withUser(db, priya, (tx) =>
          tx.update(auditEvents).set({ type: "y" }).where(eq(auditEvents.userId, priya)),
        ),
      ),
    ).toMatch(/permission denied/);
    expect(
      await pgErrorOf(
        withUser(db, priya, (tx) => tx.delete(auditEvents).where(eq(auditEvents.userId, priya))),
      ),
    ).toMatch(/permission denied/);
  });
});
