import { uuidv7 } from "@rift/core";
import {
  createDatabase,
  dueReminders,
  recordInbound,
  schema,
  withSystem,
  withUser,
} from "@rift/db";
import { seed, seedUser } from "@rift/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { configureReminders, fireReminder } from "./reminders.js";

const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

// +999 is an unassigned country code: never a real person (AGENTS.md).
const PHONE = "+99966660001";
let priya = "";

beforeAll(async () => {
  configureReminders(db);
  const adminUrl = inject("adminUrl");
  priya = await seedUser(adminUrl, "Priya");
  await seed(adminUrl, [
    [
      "insert into app.channel_identities (id, user_id, channel, external_id, verified_at) values ($1, $2, 'whatsapp', $3, now())",
      [uuidv7(), priya, PHONE],
    ],
  ]);
  await withSystem(db, (tx) =>
    recordInbound(tx, {
      channel: "whatsapp",
      shard: 0,
      sender: PHONE,
      channelMessageId: "r-1",
      text: "hi",
      media: [],
      forwarded: false,
      addressedToRift: true,
      sentAt: new Date(),
    }),
  );
});

async function reminder(dueAt: Date, recurrence: string | null = null): Promise<string> {
  const id = uuidv7();
  await withUser(db, priya, (tx) =>
    tx.insert(schema.reminders).values({
      id,
      userId: priya,
      text: "Pack swim kit",
      dueAt,
      timeZone: "Asia/Singapore",
      recurrence,
    }),
  );
  return id;
}
const outbox = () => withUser(db, priya, (tx) => tx.select().from(schema.outboxMessages));
const row = async (id: string) =>
  (
    await withUser(db, priya, (tx) =>
      tx.select().from(schema.reminders).where(eq(schema.reminders.id, id)),
    )
  )[0];

describe("reminders fire (ADR-0006)", () => {
  it("finds due reminders, with a short lookahead, across users", async () => {
    const id = await reminder(new Date(Date.now() + 10_000));
    const later = await reminder(new Date(Date.now() + 3_600_000));
    const due = await withSystem(db, (tx) => dueReminders(tx, new Date(Date.now() + 20_000), 100));
    expect(due.map((d) => d.id)).toContain(id);
    expect(due.map((d) => d.id)).not.toContain(later);
  });

  it("sends a one-off reminder exactly once", async () => {
    const id = await reminder(new Date(Date.now() - 1000));
    expect(await fireReminder(id, priya)).toBe("sent");
    expect(await fireReminder(id, priya)).toBe("skipped");
    expect(
      (await outbox()).filter((o) => o.idempotencyKey.startsWith(`reminder:${id}`)),
    ).toHaveLength(1);
    expect((await row(id))?.status).toBe("sent");
  });

  it("rolls a repeating reminder to its next occurrence", async () => {
    const due = new Date("2026-10-15T12:00:00Z"); // Thu 8pm SGT
    const id = await reminder(due, "FREQ=WEEKLY;BYDAY=TH");
    expect(await fireReminder(id, priya, new Date("2026-10-15T12:00:05Z"))).toBe("sent");
    const r = await row(id);
    expect(r?.status).toBe("scheduled");
    expect(r?.dueAt.toISOString()).toBe("2026-10-22T12:00:00.000Z");
  });

  it("skips cancelled reminders", async () => {
    const id = await reminder(new Date(Date.now() - 1000));
    await withUser(db, priya, (tx) =>
      tx.update(schema.reminders).set({ status: "cancelled" }).where(eq(schema.reminders.id, id)),
    );
    expect(await fireReminder(id, priya)).toBe("skipped");
  });

  it("can't reach someone who never messaged Rift", async () => {
    const meera = await seedUser(inject("adminUrl"), "Meera");
    const id = uuidv7();
    await withUser(db, meera, (tx) =>
      tx.insert(schema.reminders).values({
        id,
        userId: meera,
        text: "x",
        dueAt: new Date(Date.now() - 1000),
        timeZone: "Asia/Singapore",
      }),
    );
    expect(await fireReminder(id, meera)).toBe("skipped");
  });
});
