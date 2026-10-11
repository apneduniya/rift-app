import { uuidv7 } from "@rift/core";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, inject, it } from "vitest";
import { createDatabase } from "./client.js";
import { withUser } from "./dal.js";
import { finishApproval, settleApproval, useGrant } from "./permissions.js";
import { actionExecutions, approvalRequests, grants } from "./schema/index.js";
import { pgErrorOf, seed, seedUser } from "./test/fixtures.js";

const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

const inAnHour = () => new Date(Date.now() + 3_600_000);

async function card(userId: string, actionHash = "hash-1"): Promise<string> {
  const id = uuidv7();
  await withUser(db, userId, (tx) =>
    tx.insert(approvalRequests).values({
      id,
      userId,
      capability: "email.send",
      tool: "gmail_send",
      actionHash,
      preview: { to: ["ms.tan@example.com"], subject: "Pickup" },
      expiresAt: inAnHour(),
    }),
  );
  return id;
}

describe("approval cards (ADR-0010 §4)", () => {
  it("settles only with the matching action hash, once", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    const id = await card(priya);
    const settle = (hash: string) =>
      withUser(db, priya, (tx) =>
        settleApproval(tx, { approvalId: id, actionHash: hash, approve: true, via: "chat" }),
      );
    expect(await settle("tampered")).toBe(false);
    expect(await settle("hash-1")).toBe(true);
    expect(await settle("hash-1")).toBe(false);
    expect(await withUser(db, priya, (tx) => finishApproval(tx, id, true))).toBe(true);
    expect(await withUser(db, priya, (tx) => finishApproval(tx, id, true))).toBe(false);
  });

  it("cannot be settled by someone else", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    const arjun = await seedUser(adminUrl, "Arjun");
    const id = await card(priya);
    expect(
      await withUser(db, arjun, (tx) =>
        settleApproval(tx, { approvalId: id, actionHash: "hash-1", approve: true, via: "chat" }),
      ),
    ).toBe(false);
  });

  it("cannot be settled after it expires", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    const id = await card(priya);
    await seed(adminUrl, [
      [
        "update app.approval_requests set expires_at = now() - interval '1 minute' where id = $1",
        [id],
      ],
    ]);
    expect(
      await withUser(db, priya, (tx) =>
        settleApproval(tx, { approvalId: id, actionHash: "hash-1", approve: true, via: "chat" }),
      ),
    ).toBe(false);
  });

  it("cannot be marked approved by a plain update or created pre-approved", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    const id = await card(priya);
    expect(
      await pgErrorOf(
        withUser(db, priya, (tx) =>
          tx.update(approvalRequests).set({ state: "approved" }).where(eq(approvalRequests.id, id)),
        ),
      ),
    ).toMatch(/permission denied/);
    expect(
      await pgErrorOf(
        withUser(db, priya, (tx) =>
          tx.insert(approvalRequests).values({
            id: uuidv7(),
            userId: priya,
            capability: "email.send",
            tool: "gmail_send",
            actionHash: "h",
            preview: {},
            state: "approved",
            expiresAt: inAnHour(),
          }),
        ),
      ),
    ).toMatch(/row-level security/);
  });
});

async function grant(
  userId: string,
  values: Partial<typeof grants.$inferInsert> = {},
): Promise<string> {
  const id = uuidv7();
  await withUser(db, userId, (tx) =>
    tx.insert(grants).values({
      id,
      userId,
      capability: "email.send",
      kind: "recipient",
      scope: { recipients: ["ms.tan@example.com"] },
      expiresAt: inAnHour(),
      createdVia: "card",
      ...values,
    }),
  );
  return id;
}

describe("standing grants (ADR-0010 §2)", () => {
  it("respects max uses, even when once grants are reused", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    const id = await grant(priya, { kind: "once", actionHash: "h", maxUses: 1 });
    expect(await withUser(db, priya, (tx) => useGrant(tx, id))).toBe(true);
    expect(await withUser(db, priya, (tx) => useGrant(tx, id))).toBe(false);
  });

  it("stops working once revoked or expired", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    const revoked = await grant(priya);
    await withUser(db, priya, (tx) =>
      tx.update(grants).set({ revokedAt: new Date() }).where(eq(grants.id, revoked)),
    );
    expect(await withUser(db, priya, (tx) => useGrant(tx, revoked))).toBe(false);
    const expired = await grant(priya);
    await seed(adminUrl, [
      ["update app.grants set expires_at = now() - interval '1 minute' where id = $1", [expired]],
    ]);
    expect(await withUser(db, priya, (tx) => useGrant(tx, expired))).toBe(false);
  });

  it("refuses unbounded grants except household, routine and calendar", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    expect(await pgErrorOf(grant(priya, { expiresAt: null }))).toMatch(/grants_bounded/);
    await grant(priya, { kind: "household", expiresAt: null, scope: { household: true } });
  });

  it("can't be used by another user or have its scope changed", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    const arjun = await seedUser(adminUrl, "Arjun");
    const id = await grant(priya);
    expect(await withUser(db, arjun, (tx) => useGrant(tx, id))).toBe(false);
    expect(
      await pgErrorOf(
        withUser(db, priya, (tx) =>
          tx
            .update(grants)
            .set({ scope: { recipients: ["*"] } })
            .where(eq(grants.id, id)),
        ),
      ),
    ).toMatch(/permission denied/);
  });
});

describe("action executions", () => {
  it("never records the same action twice", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    const approvalId = await card(priya);
    const row = () => ({
      id: uuidv7(),
      userId: priya,
      idempotencyKey: approvalId,
      approvalId,
      capability: "email.send",
      tool: "gmail_send",
      actionHash: "hash-1",
    });
    await withUser(db, priya, (tx) => tx.insert(actionExecutions).values(row()));
    expect(
      await pgErrorOf(withUser(db, priya, (tx) => tx.insert(actionExecutions).values(row()))),
    ).toMatch(/duplicate key|action_executions_idempotency_uq/);
  });

  it("requires an approval or a grant behind every action", async () => {
    const priya = await seedUser(adminUrl, "Priya");
    expect(
      await pgErrorOf(
        withUser(db, priya, (tx) =>
          tx.insert(actionExecutions).values({
            id: uuidv7(),
            userId: priya,
            idempotencyKey: uuidv7(),
            capability: "email.send",
            tool: "gmail_send",
            actionHash: "h",
          }),
        ),
      ),
    ).toMatch(/action_executions_authorised/);
  });
});
