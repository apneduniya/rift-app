import { uuidv7 } from "@rift/core";
import { eq } from "drizzle-orm";
import pg from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { createDatabase } from "./client.js";
import { withUser } from "./dal.js";
import { forgetFact } from "./memory.js";
import {
  episodeFacts,
  episodes,
  memoryFacts,
  memoryReviewItems,
  procedures,
  sourceRefs,
  turnMemoryUse,
} from "./schema/index.js";
import { pgErrorOf, seedUser } from "./test/fixtures.js";

const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

async function privateFact(userId: string, statement: string): Promise<string> {
  const factId = uuidv7();
  const sourceId = uuidv7();
  const now = new Date();
  await withUser(db, userId, async (tx) => {
    await tx.insert(sourceRefs).values({
      id: sourceId,
      ownerUserId: userId,
      visibility: "private",
      sourceType: "message",
      sourceId: uuidv7(),
      trust: "user_direct",
      observedAt: now,
    });
    await tx.insert(memoryFacts).values({
      id: factId,
      ownerUserId: userId,
      visibility: "private",
      statement,
      statementHash: uuidv7(),
      kind: "preference",
      status: "confirmed",
      confidence: 1,
      observedAt: now,
      lastSeenAt: now,
      primarySourceId: sourceId,
    });
  });
  return factId;
}

describe("forget cascades (ADR-0008)", () => {
  it("marks episodes built from a forgotten fact dirty and drops it from the use log", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    const fact = await privateFact(priya, "Priya dislikes coriander");
    const episode = uuidv7();
    const turn = uuidv7();
    const now = new Date();
    await withUser(db, priya, async (tx) => {
      await tx.insert(episodes).values({
        id: episode,
        ownerUserId: priya,
        visibility: "private",
        kind: "conversation",
        summary: "Talked about dinner",
        startedAt: now,
        endedAt: now,
        observedAt: now,
      });
      await tx.insert(episodeFacts).values({ episodeId: episode, factId: fact });
      await tx.insert(turnMemoryUse).values({ turnId: turn, userId: priya, factId: fact, rank: 1 });
    });
    expect(await withUser(db, priya, (tx) => forgetFact(tx, fact))).toBe(true);
    const [ep] = await withUser(db, priya, (tx) =>
      tx.select().from(episodes).where(eq(episodes.id, episode)),
    );
    expect(ep?.dirty).toBe(true);
    const admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    const r = await admin.query(
      "select count(*)::int as n from app.turn_memory_use where turn_id = $1",
      [turn],
    );
    await admin.end();
    expect(r.rows[0]?.n).toBe(0);
  });
});

describe("procedures, review queue and use log", () => {
  it("keeps procedures short and private to their owner", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    const arjun = await seedUser(adminUrl, "Arjun");
    const id = uuidv7();
    await withUser(db, priya, (tx) =>
      tx.insert(procedures).values({
        id,
        userId: priya,
        appliesTo: "morning_brief",
        instruction: "School items first.",
        origin: "user_stated",
      }),
    );
    expect(
      await withUser(db, arjun, (tx) => tx.select().from(procedures).where(eq(procedures.id, id))),
    ).toEqual([]);
    expect(
      await pgErrorOf(
        withUser(db, priya, (tx) =>
          tx.insert(procedures).values({
            id: uuidv7(),
            userId: priya,
            appliesTo: "x",
            instruction: "a".repeat(301),
            origin: "user_stated",
          }),
        ),
      ),
    ).toMatch(/procedures_short/);
  });

  it("limits proposed-fact batches to five", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    const ids = Array.from({ length: 6 }, () => uuidv7());
    expect(
      await pgErrorOf(
        withUser(db, priya, (tx) =>
          tx
            .insert(memoryReviewItems)
            .values({ id: uuidv7(), userId: priya, kind: "proposed_batch", factIds: ids }),
        ),
      ),
    ).toMatch(/memory_review_batch_size/);
    await withUser(db, priya, (tx) =>
      tx
        .insert(memoryReviewItems)
        .values({ id: uuidv7(), userId: priya, kind: "proposed_batch", factIds: ids.slice(0, 5) }),
    );
  });

  it("logs exactly one memory per use row", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    expect(
      await pgErrorOf(
        withUser(db, priya, (tx) =>
          tx.insert(turnMemoryUse).values({ turnId: uuidv7(), userId: priya, rank: 1 }),
        ),
      ),
    ).toMatch(/turn_memory_use_one_target/);
  });
});
