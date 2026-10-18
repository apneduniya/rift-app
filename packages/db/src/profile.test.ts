import { uuidv7 } from "@rift/core";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { inject } from "vitest";
import { createDatabase } from "./client.js";
import { withSystem, withUser } from "./dal.js";
import {
  claimProfileScans,
  forgetProfileAccount,
  latestProfileScan,
  profileAccountItemCount,
  profileCandidateViews,
  queueProfileScan,
  storeProfileItems,
  updateProfileCandidate,
} from "./profile.js";
import { profileCandidates, profileCandidateSources, profileScans } from "./schema/index.js";
import { pgErrorOf, seedUser } from "./test/fixtures.js";

const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

const mail = (id: string, account = "priya@example.com", quote: string | null = null) => ({
  account,
  type: "mail" as const,
  id,
  at: "2026-09-01T02:00:00.000Z",
  quote,
});

async function scanWithChild(userId: string) {
  const scanId = await withUser(db, userId, (tx) => queueProfileScan(tx, { id: uuidv7(), userId }));
  await withUser(db, userId, (tx) =>
    storeProfileItems(tx, {
      userId,
      scanId,
      items: [
        {
          id: uuidv7(),
          kind: "child",
          key: "child:aarav",
          details: { kind: "child", name: "Aarav" },
          sources: [
            mail("g-1", "priya@example.com", "Aarav's class"),
            mail("o-1", "priya@work.example.org"),
          ],
        },
        {
          id: uuidv7(),
          kind: "work",
          key: "work:acme",
          details: { kind: "work", name: "Acme" },
          sources: [mail("o-2", "priya@work.example.org")],
        },
      ],
    }),
  );
  return scanId;
}

describe("profile scan (ADR-0023)", () => {
  it("queues one scan per person, and another only when asked", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    const first = await withUser(db, priya, (tx) =>
      queueProfileScan(tx, { id: uuidv7(), userId: priya }),
    );
    const again = await withUser(db, priya, (tx) =>
      queueProfileScan(tx, { id: uuidv7(), userId: priya, again: true }),
    );
    expect(again).toBe(first); // still open: the same one
    await withUser(db, priya, (tx) =>
      tx.update(profileScans).set({ status: "ready" }).where(eq(profileScans.id, first)),
    );
    expect(
      await withUser(db, priya, (tx) => queueProfileScan(tx, { id: uuidv7(), userId: priya })),
    ).toBe(first);
    const next = await withUser(db, priya, (tx) =>
      queueProfileScan(tx, { id: uuidv7(), userId: priya, again: true }),
    );
    expect(next).not.toBe(first);
    expect((await withUser(db, priya, latestProfileScan))?.status).toBe("queued");
  });

  it("lets the sweep claim a queued scan once until the claim lapses", async () => {
    const meera = await seedUser(adminUrl, "Meera");
    const id = await withUser(db, meera, (tx) =>
      queueProfileScan(tx, { id: uuidv7(), userId: meera }),
    );
    const claimed = await withSystem(db, (tx) => claimProfileScans(tx, 100, 60));
    expect(claimed.map((c) => c.id)).toContain(id);
    const again = await withSystem(db, (tx) => claimProfileScans(tx, 100, 60));
    expect(again.map((c) => c.id)).not.toContain(id);
    const lapsed = await withSystem(db, (tx) => claimProfileScans(tx, 100, 0));
    expect(lapsed.map((c) => c.id)).toContain(id);
  });

  it("keeps scans, candidates and sources to their owner (RLS)", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    const arjun = await seedUser(adminUrl, "Arjun");
    const scanId = await scanWithChild(priya);
    expect(await withUser(db, arjun, (tx) => tx.select().from(profileScans))).toEqual([]);
    expect(await withUser(db, arjun, (tx) => tx.select().from(profileCandidates))).toEqual([]);
    expect(await withUser(db, arjun, (tx) => tx.select().from(profileCandidateSources))).toEqual(
      [],
    );
    expect(await withSystem(db, (tx) => tx.select().from(profileCandidates))).toEqual([]);
    // Nor can Arjun write into Priya's scan, or as Priya.
    expect(
      await pgErrorOf(
        withUser(db, arjun, (tx) =>
          tx.insert(profileCandidates).values({
            id: uuidv7(),
            userId: arjun,
            scanId,
            kind: "child",
            key: "child:x",
            details: { kind: "child", name: "X" },
          }),
        ),
      ),
    ).toMatch(/row-level security/);
    const [candidate] = await withUser(db, priya, (tx) => tx.select().from(profileCandidates));
    const changed = await withUser(db, arjun, (tx) =>
      updateProfileCandidate(tx, candidate?.id ?? "", { status: "removed" }),
    );
    expect(changed).toBe(false);
  });

  it("counts distinct mails per candidate and keeps one quote", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    const scanId = await scanWithChild(priya);
    const views = await withUser(db, priya, (tx) => profileCandidateViews(tx, scanId));
    const child = views.find((v) => v.kind === "child");
    expect(child).toMatchObject({
      mails: 2,
      events: 0,
      quote: "Aarav's class",
      status: "proposed",
    });
  });

  it("removing an account deletes its sources and the candidates left with none", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    const scanId = await scanWithChild(priya);
    expect(
      await withUser(db, priya, (tx) => profileAccountItemCount(tx, "Priya@Work.example.org")),
    ).toBe(2);
    const gone = await withUser(db, priya, (tx) =>
      forgetProfileAccount(tx, "priya@work.example.org"),
    );
    expect(gone).toBe(1); // work went; Aarav keeps his Gmail source
    const views = await withUser(db, priya, (tx) => profileCandidateViews(tx, scanId));
    expect(views.map((v) => [v.kind, v.mails])).toEqual([["child", 1]]);
  });
});
