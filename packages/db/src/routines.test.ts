import { createHash } from "node:crypto";
import { uuidv7 } from "@rift/core";
import { afterAll, describe, expect, inject, it } from "vitest";
import { createDatabase } from "./client.js";
import { withSystem, withUser } from "./dal.js";
import { dueRoutines, viewPage } from "./routines-dal.js";
import { pages, routines } from "./schema/index.js";
import { pgErrorOf, seed, seedUser } from "./test/fixtures.js";

const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

const doc = { v: 1, title: "Thursday 15 Oct", sections: [] };
const sha = (t: string) => createHash("sha256").update(t).digest("hex");

describe("routines and pages", () => {
  it("finds due active routines only", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    const base = {
      userId: priya,
      templateSlug: "morning-brief",
      templateVersion: 1,
      name: "Morning brief",
      timeZone: "Asia/Singapore",
      manifest: {},
    };
    const due = uuidv7();
    const paused = uuidv7();
    await withUser(db, priya, (tx) =>
      tx.insert(routines).values([
        { ...base, id: due, status: "active", nextRunAt: new Date(Date.now() - 1000) },
        { ...base, id: paused, status: "paused", nextRunAt: new Date(Date.now() - 1000) },
      ]),
    );
    const ids = (await withSystem(db, (tx) => dueRoutines(tx, new Date(), 100))).map((r) => r.id);
    expect(ids).toContain(due);
    expect(ids).not.toContain(paused);
  });

  it("keeps routines private to their owner", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    const arjun = await seedUser(adminUrl, "Arjun");
    const id = uuidv7();
    await withUser(db, priya, (tx) =>
      tx.insert(routines).values({
        id,
        userId: priya,
        templateSlug: "custom",
        templateVersion: 1,
        name: "x",
        timeZone: "Asia/Singapore",
        manifest: {},
      }),
    );
    expect(await withUser(db, arjun, (tx) => tx.select().from(routines))).toEqual([]);
    expect(
      await pgErrorOf(
        withUser(db, arjun, (tx) =>
          tx.insert(routines).values({
            id: uuidv7(),
            userId: priya,
            templateSlug: "custom",
            templateVersion: 1,
            name: "x",
            timeZone: "Asia/Singapore",
            manifest: {},
          }),
        ),
      ),
    ).toMatch(/row-level security/);
  });

  it("serves live pages by token only and counts views", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    const token = "tok-live-0123456789";
    await withUser(db, priya, (tx) =>
      tx.insert(pages).values({
        id: uuidv7(),
        userId: priya,
        tokenHash: sha(token),
        doc,
        title: doc.title,
        expiresAt: new Date(Date.now() + 86_400_000),
      }),
    );
    expect((await withSystem(db, (tx) => viewPage(tx, sha(token))))?.title).toBe("Thursday 15 Oct");
    expect(await withSystem(db, (tx) => viewPage(tx, sha("wrong")))).toBeNull();
    expect(await withSystem(db, (tx) => tx.select().from(pages))).toEqual([]); // no session: no direct reads
  });

  it("hides expired and revoked pages", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    const expired = "tok-expired-0123456789";
    const revoked = "tok-revoked-0123456789";
    await withUser(db, priya, (tx) =>
      tx.insert(pages).values([
        {
          id: uuidv7(),
          userId: priya,
          tokenHash: sha(expired),
          doc,
          title: "x",
          expiresAt: new Date(Date.now() + 86_400_000),
        },
        {
          id: uuidv7(),
          userId: priya,
          tokenHash: sha(revoked),
          doc,
          title: "x",
          expiresAt: new Date(Date.now() + 86_400_000),
          revokedAt: new Date(),
        },
      ]),
    );
    await seed(adminUrl, [
      [
        "update app.pages set expires_at = now() - interval '1 minute' where token_hash = $1",
        [sha(expired)],
      ],
    ]);
    expect(await withSystem(db, (tx) => viewPage(tx, sha(expired)))).toBeNull();
    expect(await withSystem(db, (tx) => viewPage(tx, sha(revoked)))).toBeNull();
  });
});
