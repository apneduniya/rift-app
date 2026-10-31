import { uuidv7 } from "@rift/core";
import {
  createDatabase,
  ensureMyHousehold,
  myFamily,
  saveChildProfile,
  schema,
  storeProfileItems,
  withUser,
} from "@rift/db";
import { seedUser } from "@rift/db/testing";
import { and, eq } from "drizzle-orm";
import { afterAll, describe, expect, inject, it } from "vitest";
import type { AppConnector } from "./composio";
import { removeConnection, storedItemCount } from "./connections";
import {
  editCandidate,
  getProfileView,
  partnerSuggestion,
  profileReady,
  reviewCandidate,
  saveProfile,
} from "./profile";

const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());
const NOW = new Date("2026-10-12T09:00:00+08:00");

const src = (id: string, account = "priya@example.com", quote: string | null = null) => ({
  account,
  type: "mail" as const,
  id,
  at: "2026-09-20T01:00:00.000Z",
  quote,
});

/** A parent with a family and a finished scan: Aarav (14 mails), a partner, work, a tutor. */
async function parentWithScan(name = "Priya") {
  const userId = await seedUser(adminUrl, name);
  await withUser(db, userId, (tx) => ensureMyHousehold(tx));
  const scanId = uuidv7();
  await withUser(db, userId, async (tx) => {
    await tx
      .insert(schema.profileScans)
      .values({ id: scanId, userId, status: "ready", billMails: 3, travelItems: 0 });
    await storeProfileItems(tx, {
      userId,
      scanId,
      items: [
        {
          id: uuidv7(),
          kind: "child",
          key: "child:aarav",
          details: { kind: "child", name: "Aarav", age: 14, school_level: "Sec 2" },
          sources: Array.from({ length: 14 }, (_, i) =>
            src(`g${i}`, "priya@example.com", i === 0 ? "Dear parent of Aarav" : null),
          ),
        },
        {
          id: uuidv7(),
          kind: "partner",
          key: "partner:arjun",
          details: { kind: "partner", name: "Arjun Shah" },
          sources: [src("g20")],
        },
        {
          id: uuidv7(),
          kind: "work",
          key: "work:acme",
          details: { kind: "work", name: "Acme", role: "designer" },
          sources: [src("o1", "priya@work.example.org", "Acme HR")],
        },
        {
          id: uuidv7(),
          kind: "key_contact",
          key: "key_contact:mrs tan",
          details: { kind: "key_contact", name: "Mrs Tan", role: "maths tutor", for: "Aarav" },
          sources: [src("g30")],
        },
      ],
    });
  });
  return { userId, scanId };
}

const ids = async (userId: string) => {
  const v = await getProfileView(db, userId, NOW);
  return Object.fromEntries([...v.family, ...v.about].map((i) => [i.kind, i.id]));
};

describe("What I learned (ADR-0023)", () => {
  it("shows family and about-you items with where each was found", async () => {
    const { userId } = await parentWithScan();
    const v = await getProfileView(db, userId, NOW);
    expect(v.scan).toMatchObject({ status: "ready", saved: false });
    expect(v.family.map((i) => [i.name, i.line, i.sources])).toEqual([
      ["Aarav", "14 · Sec 2", "found in 14 mails"],
      ["Arjun Shah", "Partner", "found in 1 mail"],
    ]);
    expect(v.about.map((i) => i.kind)).toEqual(["work", "key_contact"]);
    // Suggested from what was found: a child (school, homework) and bills; no travel, no trip page.
    expect(v.automations.map((a) => a.slug)).toEqual([
      "school-mail-calendar",
      "bills-due",
      "daily-summary",
      "homework-check",
    ]);
    expect(v.automations.filter((a) => a.on).map((a) => a.slug)).toEqual([
      "school-mail-calendar",
      "bills-due",
      "daily-summary",
    ]);
    expect(v.moreToSuggest).toBe(false);
    expect(await profileReady(db, userId)).toBe(true);
  });

  it("suggests only the summary until the read finds a reason for more", async () => {
    const userId = await seedUser(adminUrl, "Kiran");
    await withUser(db, userId, (tx) => ensureMyHousehold(tx));
    await withUser(db, userId, (tx) =>
      tx.insert(schema.profileScans).values({ id: uuidv7(), userId, status: "reading" }),
    );
    const v = await getProfileView(db, userId, NOW);
    expect(v.automations.map((a) => a.slug)).toEqual(["daily-summary"]);
    expect(v.moreToSuggest).toBe(true);
  });

  it("confirms, edits (same kind only) and removes the person's own items", async () => {
    const { userId } = await parentWithScan();
    const other = await seedUser(adminUrl, "Meera");
    const i = await ids(userId);
    expect(await reviewCandidate(db, other, i["child"] ?? "", "confirm")).toBe(false);
    expect(await reviewCandidate(db, userId, i["work"] ?? "", "remove")).toBe(true);
    expect(
      await editCandidate(db, userId, i["child"] ?? "", { kind: "partner", name: "Aarav" }),
    ).toBe(false);
    expect(
      await editCandidate(db, userId, i["child"] ?? "", {
        kind: "child",
        name: "Aarav",
        age: 13,
        school_level: "Sec 1",
      }),
    ).toBe(true);
    const v = await getProfileView(db, userId, NOW);
    expect(v.family[0]).toMatchObject({ status: "confirmed", line: "13 · Sec 1" });
    expect(v.about.find((x) => x.kind === "work")?.status).toBe("removed");
  });

  it("saves confirmed items only: child profile, private facts with evidence, routines", async () => {
    const { userId } = await parentWithScan();
    const i = await ids(userId);
    for (const k of ["child", "partner", "work"])
      await reviewCandidate(db, userId, i[k] ?? "", "confirm");
    const r = await saveProfile(
      db,
      userId,
      {
        "school-mail-calendar": true,
        "bills-due": true,
        "trip-page": false,
        "daily-summary": false,
        "homework-check": true,
      },
      NOW,
    );
    expect(r).toEqual({ children: 1, facts: 3, automations: 3 });

    const family = await withUser(db, userId, (tx) => myFamily(tx));
    expect(family.find((m) => m.role === "child_profile")).toMatchObject({
      name: "Aarav",
      age: 14,
      schoolLevel: "Sec 2",
    });
    const facts = await withUser(db, userId, (tx) =>
      tx.select().from(schema.memoryFacts).where(eq(schema.memoryFacts.ownerUserId, userId)),
    );
    expect(
      facts.map((f) => [f.statement, f.status, f.visibility, f.sensitiveClass]).toSorted(),
    ).toEqual([
      ["Aarav is my child, 14 years old, Sec 2.", "confirmed", "private", null],
      ["Arjun Shah is my partner.", "confirmed", "private", null],
      ["I work at Acme as designer.", "confirmed", "private", "work"],
    ]);
    const aarav = facts.find((f) => f.statement.startsWith("Aarav"));
    const evidence = await withUser(db, userId, (tx) =>
      tx
        .select({
          quote: schema.memoryFactSources.evidenceQuote,
          type: schema.sourceRefs.sourceType,
        })
        .from(schema.memoryFactSources)
        .innerJoin(schema.sourceRefs, eq(schema.sourceRefs.id, schema.memoryFactSources.sourceId))
        .where(eq(schema.memoryFactSources.factId, aarav?.id ?? "")),
    );
    expect(evidence).toContainEqual({ quote: "Dear parent of Aarav", type: "email" });
    // The unconfirmed tutor wasn't saved.
    expect(facts.some((f) => f.statement.includes("Mrs Tan"))).toBe(false);

    const routines = await withUser(db, userId, (tx) =>
      tx
        .select({ slug: schema.routines.templateSlug, status: schema.routines.status })
        .from(schema.routines),
    );
    expect(routines.map((x) => x.slug).toSorted()).toEqual([
      "bills-due",
      "homework-check",
      "school-mail-calendar",
    ]);
    const [me] = await withUser(db, userId, (tx) =>
      tx
        .select({ dailySummary: schema.householdMembers.dailySummary })
        .from(schema.householdMembers)
        .where(eq(schema.householdMembers.userId, userId)),
    );
    expect(me?.dailySummary).toBe(false);
    expect(await partnerSuggestion(db, userId)).toBe("Arjun");
    expect(await profileReady(db, userId)).toBe(false);

    // Saving again changes nothing twice: no second child, fact or routine.
    expect(
      await saveProfile(db, userId, { "school-mail-calendar": true, "bills-due": true }, NOW),
    ).toEqual({ children: 0, facts: 0, automations: 0 });
  });

  it("doesn't add a child the family already has (the second parent's scan)", async () => {
    const { userId } = await parentWithScan();
    // A profile the other parent already added, by the same name.
    await withUser(db, userId, (tx) =>
      saveChildProfile(tx, {
        id: uuidv7(),
        name: "aarav",
        age: null,
        schoolLevel: null,
        colour: null,
      }),
    );
    const i = await ids(userId);
    await reviewCandidate(db, userId, i["child"] ?? "", "confirm");
    expect((await saveProfile(db, userId, {}, NOW)).children).toBe(0);
    const family = await withUser(db, userId, (tx) => myFamily(tx));
    expect(family.filter((m) => m.name.toLowerCase() === "aarav")).toHaveLength(1);
  });

  it("removing an account deletes what the scan found only there", async () => {
    const { userId, scanId } = await parentWithScan();
    await withUser(db, userId, (tx) =>
      tx.insert(schema.connectedAccounts).values({
        id: uuidv7(),
        userId,
        provider: "composio",
        providerAccountId: "ca_work",
        externalAccountId: "ca_work",
        toolkit: "outlook",
        scopes: [],
        email: "priya@work.example.org",
      }),
    );
    expect(await storedItemCount(db, userId, "priya@work.example.org")).toBe(1);
    const connector: AppConnector = {
      start: async () => ({ kind: "connected", externalAccountId: "x" }),
      statuses: async () => new Map(),
      address: async () => "priya@work.example.org",
      remove: async () => undefined,
    };
    expect(await removeConnection(db, connector, userId, "priya@work.example.org")).toEqual({
      removed: 1,
      failed: 0,
    });
    const left = await withUser(db, userId, (tx) =>
      tx
        .select({ kind: schema.profileCandidates.kind })
        .from(schema.profileCandidates)
        .where(and(eq(schema.profileCandidates.scanId, scanId))),
    );
    expect(left.map((l) => l.kind)).not.toContain("work");
    expect(left).toHaveLength(3);
  });
});
