import { uuidv7 } from "@rift/core";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { lastPrivateOutbound } from "./accounts-dal.js";
import { createDatabase } from "./client.js";
import { withSystem, withUser } from "./dal.js";
import {
  claimOutbox,
  failStaleMedia,
  finishOutbox,
  hasMessagedRift,
  openChat,
  recordInbound,
  redactInbound,
  setMessageMedia,
  setOptedOut,
} from "./gateway.js";
import { conversations, messages, outboxMessages } from "./schema/index.js";
import { pgErrorOf, seed, seedUser } from "./test/fixtures.js";

const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

// +999 is an unassigned country code: never a real person (AGENTS.md).
const PRIYA = "+99911110001";
const STRANGER = "+99911110002";
let priya = "";

beforeAll(async () => {
  priya = await seedUser(adminUrl, "Priya");
  await seed(adminUrl, [
    [
      "insert into app.channel_identities (id, user_id, channel, external_id, verified_at) values ($1, $2, 'whatsapp', $3, now())",
      [uuidv7(), priya, PRIYA],
    ],
  ]);
});

const inbound = (sender: string, id: string, text = "hi") => ({
  channel: "whatsapp" as const,
  shard: 7,
  sender,
  channelMessageId: id,
  text,
  media: [],
  forwarded: false,
  addressedToRift: true,
  sentAt: new Date(),
});

describe("gateway entry points (ADR-0002)", () => {
  it("stores messages from verified users and ignores redeliveries", async () => {
    const a = await withSystem(db, (tx) => recordInbound(tx, inbound(PRIYA, "m1")));
    expect(a).toMatchObject({ userId: priya, isNew: true });
    const b = await withSystem(db, (tx) => recordInbound(tx, inbound(PRIYA, "m1")));
    expect(b).toMatchObject({ messageId: a?.messageId, isNew: false });
    const rows = await withUser(db, priya, (tx) => tx.select().from(messages));
    expect(rows.filter((m) => m.channelMessageId === "m1")).toHaveLength(1);
  });

  it("stores nothing from unknown senders", async () => {
    expect(await withSystem(db, (tx) => recordInbound(tx, inbound(STRANGER, "s1")))).toBeNull();
    expect(await withSystem(db, (tx) => hasMessagedRift(tx, "whatsapp", STRANGER, false))).toBe(
      false,
    );
  });

  it("knows who has messaged Rift", async () => {
    expect(await withSystem(db, (tx) => hasMessagedRift(tx, "whatsapp", PRIYA, false))).toBe(true);
  });

  it("delivers the outbox once, in order, and records the sent message", async () => {
    const rec = await withSystem(db, (tx) => recordInbound(tx, inbound(PRIYA, "m2")));
    const conversationId = rec?.conversationId ?? "";
    for (const [key, text] of [
      ["k1", "first"],
      ["k2", "second"],
    ] as const) {
      await withUser(db, priya, (tx) =>
        tx.insert(outboxMessages).values({
          id: uuidv7(),
          userId: priya,
          conversationId,
          idempotencyKey: `${conversationId}:${key}`,
          // The second is built from a portal read: stored marked as outside content.
          payload: key === "k2" ? { text, untrusted: "school portal" } : { text },
        }),
      );
    }
    const [one, two] = await Promise.all([
      withSystem(db, (tx) => claimOutbox(tx, 7, 1)),
      withSystem(db, (tx) => claimOutbox(tx, 7, 1)),
    ]);
    const claimed = [...(one ?? []), ...(two ?? [])];
    expect(claimed.map((c) => (c.payload as { text: string }).text).toSorted()).toEqual([
      "first",
      "second",
    ]);
    expect(claimed[0]?.to).toBe(PRIYA);
    expect(await withSystem(db, (tx) => claimOutbox(tx, 7, 10))).toEqual([]);
    for (const c of claimed)
      await withSystem(db, (tx) =>
        finishOutbox(tx, c.id, { status: "sent", channelMessageId: `out-${c.idempotencyKey}` }),
      );
    const out = await withUser(db, priya, (tx) => tx.select().from(messages));
    expect(
      out
        .filter((m) => m.direction === "outbound")
        .map((m) => m.text)
        .toSorted(),
    ).toEqual(["first", "second"]);
    const marks = Object.fromEntries(
      out.filter((m) => m.direction === "outbound").map((m) => [m.text, m.untrustedSource]),
    );
    expect(marks).toMatchObject({ first: null, second: "school portal" });
  });

  it("keeps a card's 'approval card' mark on the sent message (OT-062)", async () => {
    const rec = await withSystem(db, (tx) => recordInbound(tx, inbound(PRIYA, "m-card")));
    const conversationId = rec?.conversationId ?? "";
    await withUser(db, priya, (tx) =>
      tx.insert(outboxMessages).values({
        id: uuidv7(),
        userId: priya,
        conversationId,
        idempotencyKey: `${conversationId}:card`,
        payload: { text: "Type into school.example?", untrusted: "approval card" },
      }),
    );
    for (const c of (await withSystem(db, (tx) => claimOutbox(tx, 7, 10))) ?? [])
      await withSystem(db, (tx) =>
        finishOutbox(tx, c.id, { status: "sent", channelMessageId: `out-${c.idempotencyKey}` }),
      );
    const out = await withUser(db, priya, (tx) => tx.select().from(messages));
    expect(out.find((m) => m.text === "Type into school.example?")?.untrustedSource).toBe(
      "approval card",
    );
  });

  it("never hands a portal summary on as 'the last thing Otie said'", async () => {
    const mira = await seedUser(adminUrl, "Mira");
    const MIRA = "+99911110031";
    await seed(adminUrl, [
      [
        "insert into app.channel_identities (id, user_id, channel, external_id, verified_at) values ($1, $2, 'whatsapp', $3, now())",
        [uuidv7(), mira, MIRA],
      ],
    ]);
    const rec = await withSystem(db, (tx) => recordInbound(tx, inbound(MIRA, "mira-1")));
    const out = (text: string, at: string, untrusted: string | null) =>
      seed(adminUrl, [
        [
          "insert into app.messages (id, conversation_id, direction, channel_message_id, text, untrusted_source, sent_at) values ($1, $2, 'outbound', $3, $4, $5, $6)",
          [uuidv7(), rec?.conversationId, `out-${uuidv7()}`, text, untrusted, at],
        ],
      ]);
    await out("Arjun tried an invite that expired.", "2026-10-18T10:00:00Z", null);
    expect(await lastPrivateOutbound(db, mira)).toBe("Arjun tried an invite that expired.");
    await out("Read Mira's MIMS: 1 due.", "2026-10-18T10:05:00Z", "school portal");
    expect(await lastPrivateOutbound(db, mira)).toBeNull();
  });

  it("enqueues a reply only once per idempotency key", async () => {
    const rec = await withSystem(db, (tx) => recordInbound(tx, inbound(PRIYA, "m3")));
    const row = () => ({
      id: uuidv7(),
      userId: priya,
      conversationId: rec?.conversationId ?? "",
      idempotencyKey: "turn-1:reply",
      payload: { text: "x" },
    });
    await withUser(db, priya, (tx) => tx.insert(outboxMessages).values(row()));
    expect(
      await pgErrorOf(withUser(db, priya, (tx) => tx.insert(outboxMessages).values(row()))),
    ).toMatch(/duplicate key|outbox_idempotency_uq/);
  });

  it("records a voice note's transcript and box path, never for deleted messages (ADR-0014)", async () => {
    const voice = { kind: "audio", mimeType: "audio/ogg", voice: true, state: "pending" };
    const rec = await withSystem(db, (tx) =>
      recordInbound(tx, { ...inbound(PRIYA, "v1", ""), media: [voice] }),
    );
    const id = rec?.messageId ?? "";
    const saved = [{ ...voice, state: "saved", path: `inbox/${id}.ogg`, seconds: 42 }];
    expect(
      await withSystem(db, (tx) =>
        setMessageMedia(tx, { messageId: id, media: saved, text: "swim on Tuesday" }),
      ),
    ).toBe(true);
    const row = async () =>
      (await withUser(db, priya, (tx) => tx.select().from(messages))).find((m) => m.id === id);
    expect(await row()).toMatchObject({
      text: "swim on Tuesday",
      media: saved,
      addressedToRift: true,
    });
    // A fixed reply already answered it: no turn waits for it any more.
    await withSystem(db, (tx) =>
      setMessageMedia(tx, { messageId: id, media: saved, answered: true }),
    );
    expect(await row()).toMatchObject({ text: "swim on Tuesday", addressedToRift: false });
    // Deleted for everyone: a late transcript must not bring the text back.
    await withSystem(db, (tx) =>
      redactInbound(tx, { channel: "whatsapp", shard: 7, sender: PRIYA, channelMessageId: "v1" }),
    );
    expect(
      await withSystem(db, (tx) => setMessageMedia(tx, { messageId: id, media: saved, text: "x" })),
    ).toBe(false);
    expect((await row())?.text).toBe("");
    // The app role still can't change message text directly.
    expect(
      await pgErrorOf(
        withUser(db, priya, (tx) =>
          tx.update(messages).set({ text: "x" }).where(eq(messages.id, id)),
        ),
      ),
    ).toMatch(/permission denied/);
  });

  it("fails attachments left pending by a lost hand-off, once, on its own shard", async () => {
    const pending = { kind: "image", mimeType: "image/jpeg", state: "pending" };
    const old = new Date(Date.now() - 30 * 60_000);
    const rec = await withSystem(db, (tx) =>
      recordInbound(tx, { ...inbound(PRIYA, "st1", ""), media: [pending], sentAt: old }),
    );
    expect(await withSystem(db, (tx) => failStaleMedia(tx, 8, new Date()))).toEqual([]);
    const failed = await withSystem(db, (tx) =>
      failStaleMedia(tx, 7, new Date(Date.now() - 60_000)),
    );
    expect(failed).toEqual([
      { messageId: rec?.messageId, conversationId: rec?.conversationId, userId: priya },
    ]);
    const [row] = await withUser(db, priya, (tx) =>
      tx
        .select()
        .from(messages)
        .where(eq(messages.id, rec?.messageId ?? "")),
    );
    expect(row?.media).toEqual([{ ...pending, state: "failed", reason: "timeout" }]);
    expect(await withSystem(db, (tx) => failStaleMedia(tx, 7, new Date()))).toEqual([]);
  });

  it("does not let a user queue messages into someone else's chat", async () => {
    const rec = await withSystem(db, (tx) => recordInbound(tx, inbound(PRIYA, "m4")));
    const arjun = await seedUser(adminUrl, "Arjun");
    expect(
      await pgErrorOf(
        withUser(db, arjun, (tx) =>
          tx.insert(outboxMessages).values({
            id: uuidv7(),
            userId: arjun,
            conversationId: rec?.conversationId ?? "",
            idempotencyKey: uuidv7(),
            payload: { text: "x" },
          }),
        ),
      ),
    ).toMatch(/row-level security/);
  });
});

// Queues one row in the person's private chat; returns its id and key.
const queue = async (userId: string, sender: string, tag: string) => {
  const rec = await withSystem(db, (tx) => recordInbound(tx, inbound(sender, `${tag}-in`)));
  const id = uuidv7();
  const idempotencyKey = `${rec?.conversationId}:${tag}`;
  await withUser(db, userId, (tx) =>
    tx.insert(outboxMessages).values({
      id,
      userId,
      conversationId: rec?.conversationId ?? "",
      idempotencyKey,
      payload: { text: tag },
    }),
  );
  return { id, idempotencyKey };
};
// The gateway died mid-batch this long ago: the row is still `sending`. Triggers are off for
// this one session, or `outbox_touch` would set `updated_at` back to now.
const age = (id: string, minutes: number) =>
  seed(adminUrl, [
    ["set session_replication_role = replica", []],
    [
      `update app.outbox_messages set updated_at = now() - make_interval(mins => $2) where id = $1`,
      [id, minutes],
    ],
  ]);
const row = async (userId: string, id: string) =>
  (await withUser(db, userId, (tx) => tx.select().from(outboxMessages))).find((o) => o.id === id);
const claimIds = async () =>
  (await withSystem(db, (tx) => claimOutbox(tx, 7, 50))).map((c) => c.id);

describe("a claim the gateway never finished (OT-005)", () => {
  it("hands a row back once its claim is older than the lease, and only then", async () => {
    const { id, idempotencyKey } = await queue(priya, PRIYA, "stuck-1");
    expect(await claimIds()).toContain(id);
    // Crash: the batch never finishes. A fresh claim is left alone.
    expect(await claimIds()).not.toContain(id);
    await age(id, 4);
    expect(await claimIds()).not.toContain(id);
    await age(id, 6);
    const again = await withSystem(db, (tx) => claimOutbox(tx, 7, 50));
    // Same key, so the adapter's in-memory dedupe and the outbox's unique key still apply.
    expect(again.find((c) => c.id === id)).toMatchObject({ idempotencyKey, to: PRIYA });
    expect(await row(priya, id)).toMatchObject({ status: "sending", attempts: 2 });
    await withSystem(db, (tx) =>
      finishOutbox(tx, id, { status: "sent", channelMessageId: `out-${id}` }),
    );
    expect(await row(priya, id)).toMatchObject({ status: "sent", error: null });
  });

  it("fails a row stuck on its last attempt instead of trying it forever", async () => {
    const { id } = await queue(priya, PRIYA, "stuck-2");
    expect(await claimIds()).toContain(id);
    await seed(adminUrl, [["update app.outbox_messages set attempts = 3 where id = $1", [id]]]);
    await age(id, 6);
    expect(await claimIds()).not.toContain(id);
    expect(await row(priya, id)).toMatchObject({ status: "failed", error: "stale_sending" });
  });

  it("doesn't count a claim the link dropped and put back towards that cap", async () => {
    const { id } = await queue(priya, PRIYA, "stuck-4");
    for (let i = 0; i < 3; i++) {
      expect(await claimIds()).toContain(id);
      await withSystem(db, (tx) =>
        finishOutbox(tx, id, { status: "queued", error: "not_connected" }),
      );
    }
    expect(await row(priya, id)).toMatchObject({ status: "queued", attempts: 0 });
    expect(await claimIds()).toContain(id);
    await age(id, 6);
    expect(await claimIds()).toContain(id); // handed back after one crash, not failed
    expect(await row(priya, id)).toMatchObject({ status: "sending", attempts: 2 });
  });

  it("still blocks a handed-back row for a number that opted out", async () => {
    const lena = await seedUser(adminUrl, "Lena");
    const LENA = "+99911110041";
    await seed(adminUrl, [
      [
        "insert into app.channel_identities (id, user_id, channel, external_id, verified_at) values ($1, $2, 'whatsapp', $3, now())",
        [uuidv7(), lena, LENA],
      ],
    ]);
    const { id } = await queue(lena, LENA, "stuck-3");
    expect(await claimIds()).toContain(id);
    expect(await withSystem(db, (tx) => setOptedOut(tx, "whatsapp", LENA, true, new Date()))).toBe(
      true,
    );
    await age(id, 6);
    expect(await claimIds()).not.toContain(id);
    expect(await row(lena, id)).toMatchObject({ status: "blocked", error: "opted_out" });
  });
});

describe("the chat opens when the number is linked (ADR-0015, ADR-0023)", () => {
  it("opens the person's own chat once, with no message, and only for a verified number", async () => {
    const mei = await seedUser(adminUrl, "Mei");
    const MEI = "+99911110009";
    await seed(adminUrl, [
      [
        "insert into app.channel_identities (id, user_id, channel, external_id, verified_at) values ($1, $2, 'whatsapp', $3, now())",
        [uuidv7(), mei, MEI],
      ],
    ]);
    const open = (sender: string) =>
      withSystem(db, (tx) => openChat(tx, { channel: "whatsapp", shard: 8, sender }));
    const first = await open(MEI);
    expect(first).toBeTruthy();
    expect(await open(MEI)).toBe(first);
    const mine = await withUser(db, mei, (tx) => tx.select().from(conversations));
    expect(mine.map((c) => c.id)).toEqual([first]);
    expect(await withUser(db, mei, (tx) => tx.select().from(messages))).toEqual([]);
    expect(await open("+99911110010")).toBeNull();
    // Their first message lands in the same chat.
    const r = await withSystem(db, (tx) =>
      recordInbound(tx, { ...inbound(MEI, "mei-1"), shard: 8 }),
    );
    expect(r?.conversationId).toBe(first);
  });
});
