import { uuidv7 } from "@rift/core";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createDatabase } from "./client.js";
import { withSystem, withUser } from "./dal.js";
import {
  claimOutbox,
  finishOutbox,
  type InboundRecord,
  recordEdit,
  recordInbound,
  redactInbound,
} from "./gateway.js";
import { messages, outboxMessages } from "./schema/index.js";
import { pgErrorOf, seed, seedUser } from "./test/fixtures.js";

const adminUrl = inject("adminUrl");
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(() => pool.end());

// +999 is an unassigned country code: never a real person (AGENTS.md).
const PRIYA = "+99933330001";
const ARJUN = "+99933330002";
const STRANGER = "+99933330003";
const SHARD = 3;
const GROUP = "120363000000000333@g.us";
let priya = "";
let arjun = "";
let groupId = "";

beforeAll(async () => {
  priya = await seedUser(adminUrl, "Priya");
  arjun = await seedUser(adminUrl, "Arjun");
  groupId = uuidv7();
  await seed(adminUrl, [
    [
      `insert into app.channel_identities (id, user_id, channel, external_id, verified_at)
       values ($1, $2, 'whatsapp', $3, now()), ($4, $5, 'whatsapp', $6, now())`,
      [uuidv7(), priya, PRIYA, uuidv7(), arjun, ARJUN],
    ],
    [
      "insert into app.chat_groups (id, external_id, confirmed_at) values ($1, $2, now())",
      [groupId, GROUP],
    ],
    [
      `insert into app.chat_group_members (group_id, external_id, user_id, tier, joined_at)
       values ($1, $2, $3, 'household_adult', now() - interval '1 day'),
              ($1, $4, $5, 'household_adult', now() - interval '1 day')`,
      [groupId, PRIYA, priya, ARJUN, arjun],
    ],
  ]);
});

const inbound = (sender: string, id: string, over: Partial<InboundRecord> = {}): InboundRecord => ({
  channel: "whatsapp",
  shard: SHARD,
  sender,
  channelMessageId: id,
  text: "Dinner at 7 on Friday",
  media: [],
  forwarded: false,
  addressedToRift: true,
  sentAt: new Date(),
  ...over,
});

const edit = (sender: string, target: string, editId: string, text: string, group = false) => ({
  channel: "whatsapp" as const,
  shard: SHARD,
  sender,
  ...(group ? { groupExternalId: GROUP } : {}),
  channelMessageId: target,
  editId,
  text,
  addressedToRift: false,
  sentAt: new Date(),
});

const rowsOf = (userId: string, scope?: { kind: "group"; groupId: string }) =>
  withUser(db, userId, (tx) => tx.select().from(messages), scope);

const markAnswered = (userId: string, messageId: string) =>
  withUser(db, userId, (tx) =>
    tx.update(messages).set({ turnId: uuidv7() }).where(eq(messages.id, messageId)),
  );

describe("edits (gw_edit_inbound)", () => {
  it("replaces the text in place while the message is not answered yet", async () => {
    await withSystem(db, (tx) => recordInbound(tx, inbound(PRIYA, "e1")));
    const r = await withSystem(db, (tx) =>
      recordEdit(tx, edit(PRIYA, "e1", "e1-edit", "Dinner at 8 on Friday")),
    );
    expect(r).toMatchObject({ userId: priya, outcome: "updated", addressedToRift: true });
    const rows = (await rowsOf(priya)).filter((m) => m.channelMessageId.startsWith("e1"));
    expect(rows.map((m) => m.text)).toEqual(["Dinner at 8 on Friday"]);
  });

  it("keeps an answered message as Rift saw it and records the new text once, as a revision", async () => {
    const rec = await withSystem(db, (tx) => recordInbound(tx, inbound(PRIYA, "e2")));
    await markAnswered(priya, rec?.messageId ?? "");
    const first = await withSystem(db, (tx) =>
      recordEdit(tx, edit(PRIYA, "e2", "e2-edit", "Dinner at 8 on Friday")),
    );
    expect(first).toMatchObject({ outcome: "recorded", addressedToRift: true });
    const again = await withSystem(db, (tx) =>
      recordEdit(tx, edit(PRIYA, "e2", "e2-edit", "Dinner at 8 on Friday")),
    );
    expect(again).toMatchObject({ outcome: "duplicate", messageId: first?.messageId });
    const rows = await rowsOf(priya);
    expect(rows.find((m) => m.channelMessageId === "e2")?.text).toBe("Dinner at 7 on Friday");
    const copy = rows.filter((m) => m.channelMessageId === "e2-edit");
    expect(copy).toHaveLength(1);
    expect(copy[0]).toMatchObject({
      text: "Dinner at 8 on Friday",
      revisionOf: "e2",
      replyToChannelMessageId: "e2",
      senderUserId: priya,
      turnId: null,
    });
  });

  it("ignores edits from strangers, of messages Rift doesn't have, and of someone else's message", async () => {
    expect(
      await withSystem(db, (tx) => recordEdit(tx, edit(STRANGER, "e1", "x1", "hacked"))),
    ).toBeNull();
    expect(
      await withSystem(db, (tx) => recordEdit(tx, edit(PRIYA, "nope", "x2", "hi"))),
    ).toBeNull();
    await withSystem(db, (tx) =>
      recordInbound(tx, inbound(PRIYA, "g1", { groupExternalId: GROUP, addressedToRift: false })),
    );
    expect(
      await withSystem(db, (tx) => recordEdit(tx, edit(ARJUN, "g1", "x3", "hacked", true))),
    ).toBeNull();
  });

  it("never makes an unaddressed group message addressed unless the edit mentions Rift", async () => {
    await withSystem(db, (tx) =>
      recordInbound(tx, inbound(ARJUN, "g2", { groupExternalId: GROUP, addressedToRift: false })),
    );
    const plain = await withSystem(db, (tx) =>
      recordEdit(tx, edit(ARJUN, "g2", "g2-e1", "dinner at 8", true)),
    );
    expect(plain).toMatchObject({ outcome: "updated", addressedToRift: false });
    const mention = await withSystem(db, (tx) =>
      recordEdit(tx, {
        ...edit(ARJUN, "g2", "g2-e2", "@Rift dinner at 8", true),
        addressedToRift: true,
      }),
    );
    expect(mention).toMatchObject({ outcome: "updated", addressedToRift: true });
  });
});

describe("deletes for everyone (gw_redact_inbound)", () => {
  it("wipes the text, the media and any edited copy, keeping only the marker", async () => {
    const rec = await withSystem(db, (tx) =>
      recordInbound(
        tx,
        inbound(PRIYA, "d1", {
          media: [{ kind: "image", mimeType: "image/jpeg", handle: "wa-media:d1" }],
        }),
      ),
    );
    await markAnswered(priya, rec?.messageId ?? "");
    await withSystem(db, (tx) => recordEdit(tx, edit(PRIYA, "d1", "d1-edit", "secret v2")));
    const n = await withSystem(db, (tx) =>
      redactInbound(tx, {
        channel: "whatsapp",
        shard: SHARD,
        sender: PRIYA,
        channelMessageId: "d1",
      }),
    );
    expect(n).toBe(2);
    const rows = (await rowsOf(priya)).filter((m) => m.channelMessageId.startsWith("d1"));
    expect(rows).toHaveLength(2);
    for (const m of rows) {
      expect(m.text).toBe("");
      expect(m.media).toEqual([]);
      expect(m.deletedAt).toBeInstanceOf(Date);
    }
    // A deleted message can't be edited back.
    expect(
      await withSystem(db, (tx) => recordEdit(tx, edit(PRIYA, "d1", "d1-edit2", "again"))),
    ).toBeNull();
  });

  it("only redacts in the sender's own private chat", async () => {
    await withSystem(db, (tx) => recordInbound(tx, inbound(PRIYA, "d2")));
    const n = await withSystem(db, (tx) =>
      redactInbound(tx, {
        channel: "whatsapp",
        shard: SHARD,
        sender: ARJUN,
        channelMessageId: "d2",
      }),
    );
    expect(n).toBe(0);
    expect((await rowsOf(priya)).find((m) => m.channelMessageId === "d2")?.text).not.toBe("");
  });

  it("still redacts in a group after Rift has left it, including an admin's delete", async () => {
    await withSystem(db, (tx) =>
      recordInbound(tx, inbound(ARJUN, "g3", { groupExternalId: GROUP, text: "my pin is 0000" })),
    );
    await seed(adminUrl, [["update app.chat_groups set left_at = now() where id = $1", [groupId]]]);
    try {
      const n = await withSystem(db, (tx) =>
        redactInbound(tx, {
          channel: "whatsapp",
          shard: SHARD,
          sender: PRIYA,
          groupExternalId: GROUP,
          channelMessageId: "g3",
        }),
      );
      expect(n).toBe(1);
    } finally {
      await seed(adminUrl, [
        ["update app.chat_groups set left_at = null where id = $1", [groupId]],
      ]);
    }
    const g3 = (await rowsOf(priya, { kind: "group", groupId })).find(
      (m) => m.channelMessageId === "g3",
    );
    expect(g3).toMatchObject({ text: "" });
    expect(g3?.deletedAt).toBeInstanceOf(Date);
  });

  it("gives the app role no direct way to change message text (RLS and grants unchanged)", async () => {
    const err = await pgErrorOf(
      withUser(db, priya, (tx) =>
        tx
          .update(messages)
          .set({ text: "x" })
          .where(sql`true`),
      ),
    );
    expect(err).toMatch(/permission denied/);
  });
});

describe("reactions", () => {
  it("stores an inbound reaction as its own row on the reacted message", async () => {
    await withSystem(db, (tx) =>
      recordInbound(
        tx,
        inbound(PRIYA, "r1", {
          text: "[reacted 👍]",
          reaction: "👍",
          replyToChannelMessageId: "out-1",
        }),
      ),
    );
    const r1 = (await rowsOf(priya)).find((m) => m.channelMessageId === "r1");
    expect(r1).toMatchObject({ reaction: "👍", replyToChannelMessageId: "out-1" });
  });

  it('records a sent reaction as "[reacted …]" on the message it reacts to', async () => {
    const rec = await withSystem(db, (tx) =>
      recordInbound(tx, inbound(PRIYA, "r2", { text: "thanks!" })),
    );
    await withUser(db, priya, (tx) =>
      tx.insert(outboxMessages).values({
        id: uuidv7(),
        userId: priya,
        conversationId: rec?.conversationId ?? "",
        idempotencyKey: `react:${uuidv7()}`,
        payload: { text: "", reaction: { emoji: "👍", messageId: "r2" } },
      }),
    );
    const claimed = await withSystem(db, (tx) => claimOutbox(tx, SHARD, 10));
    expect(claimed).toHaveLength(1);
    await withSystem(db, (tx) =>
      finishOutbox(tx, claimed[0]?.id ?? "", { status: "sent", channelMessageId: "react-out-1" }),
    );
    const out = (await rowsOf(priya)).find((m) => m.channelMessageId === "react-out-1");
    expect(out).toMatchObject({
      direction: "outbound",
      text: "[reacted 👍]",
      reaction: "👍",
      replyToChannelMessageId: "r2",
    });
  });
});

describe("rollout compatibility", () => {
  it("still accepts the 13-argument gw_record_inbound call of an older gateway", async () => {
    const r = await withSystem(db, (tx) =>
      tx.execute(sql`select * from app_private.gw_record_inbound(
        'whatsapp'::app.channel, ${SHARD}, ${PRIYA}, null, 'compat-1', 'hi', '[]'::jsonb, null,
        false, true, now(), ${uuidv7()}::uuid, ${uuidv7()}::uuid)`),
    );
    expect(r.rows[0]?.["is_new"]).toBe(true);
  });
});
