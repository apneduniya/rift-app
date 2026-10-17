import { uuidv7 } from "@rift/core";
import { eq } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createDatabase } from "./client.js";
import { type Scope, withUser } from "./dal.js";
import { forgetFact } from "./memory.js";
import { memoryFacts, sourceRefs } from "./schema/index.js";
import { pgErrorOf, seed, seedUser } from "./test/fixtures.js";

const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

type Visibility = "private" | "household" | "group";
let priya = "";
let arjun = "";
let ravi = "";
let meera = "";
let home = "";
let family = "";

/** Writes a source and a fact through the DAL, as the toolhost would. */
async function writeFact(
  userId: string,
  statement: string,
  visibility: Visibility,
  scope: Scope = { kind: "private" },
  extra: { householdId?: string; groupId?: string; sensitive?: boolean; observedAt?: Date } = {},
): Promise<string> {
  const factId = uuidv7();
  const sourceId = uuidv7();
  const owner = visibility === "group" ? null : userId;
  const observedAt = extra.observedAt ?? new Date();
  const place = {
    ownerUserId: owner,
    householdId: extra.householdId ?? null,
    groupId: extra.groupId ?? null,
    visibility,
  };
  await withUser(
    db,
    userId,
    async (tx) => {
      await tx.insert(sourceRefs).values({
        id: sourceId,
        ...place,
        sourceType: "message",
        sourceId: uuidv7(),
        trust: "user_direct",
        observedAt,
      });
      await tx.insert(memoryFacts).values({
        id: factId,
        ...place,
        statement,
        statementHash: uuidv7(),
        kind: "schedule",
        sensitiveClass: extra.sensitive ? "health" : null,
        status: "confirmed",
        confidence: 0.9,
        observedAt,
        lastSeenAt: observedAt,
        primarySourceId: sourceId,
      });
    },
    scope,
  );
  return factId;
}

async function visibleTo(userId: string, scope: Scope = { kind: "private" }): Promise<string[]> {
  const rows = await withUser(
    db,
    userId,
    (tx) => tx.select({ s: memoryFacts.statement }).from(memoryFacts),
    scope,
  );
  return rows.map((r) => r.s);
}

beforeAll(async () => {
  priya = await seedUser(adminUrl, "Priya");
  arjun = await seedUser(adminUrl, "Arjun");
  ravi = await seedUser(adminUrl, "Ravi");
  meera = await seedUser(adminUrl, "Meera");
  home = uuidv7();
  family = uuidv7();
  await seed(adminUrl, [
    ["insert into app.households (id) values ($1)", [home]],
    [
      "insert into app.household_members (id, household_id, user_id, role) values (uuidv7(), $1, $2, 'admin'), (uuidv7(), $1, $3, 'co_admin')",
      [home, priya, arjun],
    ],
    ["insert into app.chat_groups (id, external_id) values ($1, $2)", [family, `${family}@g.us`]],
    [
      `insert into app.chat_group_members (group_id, external_id, user_id, tier, joined_at)
       values ($1, 'p', $2, 'household_adult', now() - interval '30 days'),
              ($1, 'a', $3, 'household_adult', now() - interval '30 days')`,
      [family, priya, arjun],
    ],
  ]);
});

describe("memory scope and visibility (ADR-0008)", () => {
  it("keeps private facts to their owner", async () => {
    await writeFact(priya, "Priya prefers tea", "private");
    expect(await visibleTo(priya)).toContain("Priya prefers tea");
    expect(await visibleTo(arjun)).not.toContain("Priya prefers tea");
  });

  it("shares household facts with household members only", async () => {
    await writeFact(priya, "Ava has swim on Fridays", "household", undefined, {
      householdId: home,
    });
    expect(await visibleTo(arjun)).toContain("Ava has swim on Fridays");
    expect(await visibleTo(ravi)).not.toContain("Ava has swim on Fridays");
  });

  it("never shows private or household facts in a group turn", async () => {
    const group: Scope = { kind: "group", groupId: family };
    await writeFact(priya, "Priya's private note", "private");
    const seen = await visibleTo(priya, group);
    expect(seen).not.toContain("Priya's private note");
    expect(seen).not.toContain("Ava has swim on Fridays");
  });

  it("writes group facts only into the current group and shows them to members only", async () => {
    const group: Scope = { kind: "group", groupId: family };
    await writeFact(priya, "Saturday lunch at 1pm", "group", group, { groupId: family });
    expect(await visibleTo(arjun, group)).toContain("Saturday lunch at 1pm");
    expect(await visibleTo(arjun)).not.toContain("Saturday lunch at 1pm");
    expect(await visibleTo(ravi, group)).toEqual([]);
  });

  it("refuses private writes during a group turn", async () => {
    const group: Scope = { kind: "group", groupId: family };
    expect(await pgErrorOf(writeFact(priya, "leak", "private", group))).toMatch(
      /row-level security/,
    );
  });

  it("hides group history from a newly added member", async () => {
    const group: Scope = { kind: "group", groupId: family };
    await writeFact(priya, "Old group plan", "group", group, {
      groupId: family,
      observedAt: new Date(Date.now() - 86_400_000),
    });
    await seed(adminUrl, [
      [
        "insert into app.chat_group_members (group_id, external_id, user_id, tier, joined_at) values ($1, 'm', $2, 'friend', now())",
        [family, meera],
      ],
    ]);
    expect(await visibleTo(meera, group)).not.toContain("Old group plan");
    // While Meera is present, the group itself no longer sees older history.
    expect(await visibleTo(priya, group)).not.toContain("Old group plan");
    await withUser(db, priya, (tx) => tx.select().from(memoryFacts), group);
    await seed(adminUrl, [
      [
        "update app.chat_group_members set left_at = now() where group_id = $1 and external_id = 'm'",
        [family],
      ],
    ]);
    expect(await visibleTo(priya, group)).toContain("Old group plan");
  });

  it("keeps sensitive facts private", async () => {
    expect(
      await pgErrorOf(
        writeFact(priya, "Leo has a peanut allergy", "household", undefined, {
          householdId: home,
          sensitive: true,
        }),
      ),
    ).toMatch(/memory_facts_sensitive_stays_private/);
  });

  it("forgets: hides the fact and clears its embedding", async () => {
    const id = await writeFact(priya, "Old gym time", "private");
    await seed(adminUrl, [
      [
        `update app.memory_facts set embedding = array_fill(0.1::real, array[1024])::vector where id = $1`,
        [id],
      ],
    ]);
    expect(await withUser(db, arjun, (tx) => forgetFact(tx, id))).toBe(false);
    expect(await withUser(db, priya, (tx) => forgetFact(tx, id))).toBe(true);
    expect(await visibleTo(priya)).not.toContain("Old gym time");
    const admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    const r = await admin.query(
      "select embedding is null as cleared from app.memory_facts where id = $1",
      [id],
    );
    await admin.end();
    expect(r.rows[0]?.cleared).toBe(true);
  });

  it("cannot hide a fact with a plain update", async () => {
    const id = await writeFact(priya, "Swim kit on Thursdays", "private");
    expect(
      await pgErrorOf(
        withUser(db, priya, (tx) =>
          tx.update(memoryFacts).set({ status: "forgotten" }).where(eq(memoryFacts.id, id)),
        ),
      ),
    ).toMatch(/row-level security/);
  });

  it("lets a household adult in the group forget a group fact from 1:1, not a helper", async () => {
    const group: Scope = { kind: "group", groupId: family };
    const id = await writeFact(arjun, "Dinner at 8 on Sunday", "group", group, { groupId: family });
    expect(await withUser(db, ravi, (tx) => forgetFact(tx, id))).toBe(false);
    expect(await withUser(db, priya, (tx) => forgetFact(tx, id), group)).toBe(false);
    expect(await withUser(db, priya, (tx) => forgetFact(tx, id))).toBe(true);
    expect(await visibleTo(arjun, group)).not.toContain("Dinner at 8 on Sunday");
  });

  it("does not let another adult edit a household fact they didn't state", async () => {
    const id = await writeFact(priya, "Pickup is at 3:30", "household", undefined, {
      householdId: home,
    });
    await withUser(db, arjun, (tx) =>
      tx.update(memoryFacts).set({ statement: "changed" }).where(eq(memoryFacts.id, id)),
    );
    expect(await visibleTo(priya)).toContain("Pickup is at 3:30");
  });
});
