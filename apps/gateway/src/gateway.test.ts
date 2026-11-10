import {
  type ChannelAdapter,
  type InboundEvent,
  type OutboundMessage,
  type SendTarget,
  WhatsAppNotConnected,
} from "@rift/channels";
import { handoverAskMessage, handoverTakeMessage, uuidv7 } from "@rift/core";
import { createHash, randomBytes } from "node:crypto";
import {
  claimOutbox,
  createDatabase,
  createHouseholdInvite,
  ensureMyHousehold,
  hashCode,
  issueLinkCode,
  schema,
  withSystem,
  withUser,
  askInviteRenewal,
  askWeekHandover,
  householdInvitePreview,
  storeWeekAccount,
  weekItems,
} from "@rift/db";
import { seed, seedUser } from "@rift/db/testing";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import {
  Gateway,
  LINK_REPLIES,
  NO_GROUPS_REPLY,
  RecentSenders,
  replyFirstGate,
} from "./gateway.js";
import { FORWARD_WAIT_SECONDS, parseForwardWait, turnDelaySeconds } from "./enqueue.js";
import { GatewayStats } from "./health.js";
import { DailySendCap } from "./send-cap.js";
import { BoxWaker } from "./wake.js";

const KEY = "test-only-code-hash-key-0123456789ab";
const { db, pool } = createDatabase(inject("appUrl"));
afterAll(async () => {
  await gateway.stop(); // drops pending read/typing timers
  await pool.end();
});

/** Records sends and applies the gateway's reply-first gate, like the real adapters do. */
class FakeAdapter implements ChannelAdapter {
  readonly kind = "whatsapp";
  sent: Array<{ target: SendTarget; message: OutboundMessage }> = [];
  left: string[] = [];
  async leaveGroup(groupId: string): Promise<void> {
    this.left.push(groupId);
  }
  private n = 0;
  constructor(
    private readonly gate: (t: SendTarget, key?: string) => Promise<{ allowed: boolean }>,
  ) {}
  start = async () => undefined;
  stop = async () => undefined;
  /** Off = unpaired or reconnecting. `dropOnSend` = the connection drops during the next send. */
  connected = true;
  dropOnSend = false;
  isConnected = () => this.connected;
  async send(
    target: SendTarget,
    message: OutboundMessage,
    key: string,
  ): Promise<{ messageId: string }> {
    if (this.dropOnSend) {
      this.dropOnSend = false;
      this.connected = false;
      throw new WhatsAppNotConnected();
    }
    if (!(await this.gate(target, key)).allowed)
      throw Object.assign(new Error("blocked"), { name: "ReplyFirstViolation" });
    this.sent.push({ target, message });
    this.events.push(`send ${target.groupId ?? target.to}`);
    return { messageId: `out-${++this.n}` };
  }
  /** Read receipts, presence and sends, in order. */
  events: string[] = [];
  async markRead(target: SendTarget, ids: string[]): Promise<void> {
    this.events.push(`read ${target.groupId ?? target.to} ${ids.join(",")}`);
  }
  async typing(target: SendTarget, state = "composing"): Promise<void> {
    this.events.push(`${state} ${target.groupId ?? target.to}`);
  }
}

// +999 is an unassigned country code: never a real person (AGENTS.md).
const PRIYA = "+99955550001";
const STRANGER = "+99955550002";
const NEWCOMER = "+99955550003";
const ARJUN = "+99955550004";
const RIFT = "+99900000000";
const enqueued: Array<[string, string]> = [];
/** Message ids whose turn was told to wait for a note (a forward, OT-003). */
const waited: string[] = [];
const timers = new Map<number, { fn: () => void; ms: number }>();
let timerSeq = 0;
const recentSenders = new RecentSenders();
const stats = new GatewayStats();
const adapter = new FakeAdapter(replyFirstGate(db, recentSenders));
const gateway = new Gateway({
  db,
  adapter,
  shard: 3,
  codeHashKey: KEY,
  links: {
    setupUrl: "https://rift.example.com/start",
    supportEmail: "help@rift.example.com",
  },
  recentSenders,
  riftNumber: RIFT,
  enqueueTurn: async (c, u, o) => {
    enqueued.push([c, u]);
    if (o?.forward) waited.push(c);
  },
  stats,
  // Read/typing timers run only when a test calls `runTimers()` (presence.test.ts covers timing).
  presence: {
    setTimer: (fn, ms) => {
      const id = ++timerSeq;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimer: (id) => void timers.delete(id as number),
  },
});
/**
 * Runs the short timers pending right now (read and typing delays, not the ones they schedule and
 * not the give-up timer), then lets promises settle.
 */
async function runTimers(): Promise<void> {
  const due = Array.from(timers); // a snapshot: not the timers these schedule
  for (const [id, t] of due) {
    if (t.ms > 5_000) continue;
    timers.delete(id);
    t.fn();
  }
  await new Promise((r) => setImmediate(r));
}
let priya = "";

const event = (from: string, messageId: string, text: string): InboundEvent => ({
  channel: "whatsapp",
  shard: 3,
  messageId,
  from,
  addressedToRift: true,
  text,
  media: [],
  forwarded: false,
  receivedAt: new Date(),
});

beforeAll(async () => {
  const adminUrl = inject("adminUrl");
  priya = await seedUser(adminUrl, "Priya");
  await seed(adminUrl, [
    [
      "insert into app.channel_identities (id, user_id, channel, external_id, verified_at) values ($1, $2, 'whatsapp', $3, now())",
      [uuidv7(), priya, PRIYA],
    ],
  ]);
});

describe("gateway (ADR-0002 §2)", () => {
  it("sends a stranger the setup script and stores nothing", async () => {
    await gateway.onInbound(event(STRANGER, "s1", "hello?"));
    // Read first, at once, because the reply is ready; no "typing…" without a turn.
    expect(adapter.events).toEqual([`read ${STRANGER} s1`, `send ${STRANGER}`]);
    expect(adapter.sent.at(-1)).toMatchObject({
      target: { to: STRANGER },
      message: { text: expect.stringContaining("https://rift.example.com/start") },
    });
    await gateway.onInbound(event(STRANGER, "s2", "1"));
    expect(adapter.sent.at(-1)?.message.text).toContain(
      "Claude (from Anthropic) or ChatGPT (from OpenAI)",
    );
    expect(enqueued).toEqual([]);
  });

  it("links a new number by reverse OTP and confirms it once", async () => {
    const meera = await seedUser(inject("adminUrl"), "Meera");
    await withUser(db, meera, (tx) =>
      issueLinkCode(tx, { id: uuidv7(), codeHash: hashCode("K7QM4F2X", KEY), ttlSeconds: 900 }),
    );
    await gateway.onInbound(event(NEWCOMER, "n1", "Hi Otie, link my family. Code OT-K7QM-4F2X"));
    expect(adapter.sent.at(-1)).toMatchObject({
      target: { to: NEWCOMER },
      message: { text: LINK_REPLIES.linked },
    });
    await gateway.onInbound(event(NEWCOMER, "n2", "what can you do?"));
    expect(enqueued.at(-1)?.[1]).toBe(meera);
  });

  it("turns a verified user's message into exactly one turn", async () => {
    const before = enqueued.length;
    await gateway.onInbound(event(PRIYA, "p1", "remind me to call mum"));
    await gateway.onInbound(event(PRIYA, "p1", "remind me to call mum"));
    expect(enqueued.slice(before)).toHaveLength(1);
    expect(enqueued.at(-1)?.[1]).toBe(priya);
  });

  it("never lets Rift message someone who hasn't written to it", async () => {
    const gate = replyFirstGate(db, new RecentSenders());
    expect(await gate({ channel: "whatsapp", shard: 3, to: "+99955550099" })).toMatchObject({
      allowed: false,
    });
    expect(await gate({ channel: "whatsapp", shard: 3, to: PRIYA })).toMatchObject({
      allowed: true,
    });
  });

  it("delivers the outbox and records what was sent", async () => {
    const conversationId = enqueued.at(-1)?.[0] ?? "";
    await withUser(db, priya, (tx) =>
      tx.insert(schema.outboxMessages).values({
        id: uuidv7(),
        userId: priya,
        conversationId,
        idempotencyKey: uuidv7(),
        payload: { text: "Done: I'll remind you." },
      }),
    );
    const mark = adapter.events.length;
    expect(await gateway.drainOutbox()).toBe(1);
    expect(stats.lastInboundAt).not.toBeNull();
    expect(stats.lastOutboundAt).not.toBeNull();
    expect(adapter.sent.at(-1)).toMatchObject({
      target: { to: PRIYA },
      message: { text: "Done: I'll remind you." },
    });
    // The reply came before the paced read receipt: it goes out right before the reply.
    expect(adapter.events.slice(mark)).toEqual([`read ${PRIYA} p1`, `send ${PRIYA}`]);
    const out = await withUser(db, priya, (tx) => tx.select().from(schema.messages));
    expect(out.some((m) => m.direction === "outbound" && m.text === "Done: I'll remind you.")).toBe(
      true,
    );
    expect(await gateway.drainOutbox()).toBe(0);
  });

  it("leaves the outbox queued while the adapter is not connected, then sends", async () => {
    const conversationId = enqueued.at(-1)?.[0] ?? "";
    const ids = [uuidv7(), uuidv7()];
    await withUser(db, priya, (tx) =>
      tx.insert(schema.outboxMessages).values(
        ids.map((id, i) => ({
          id,
          userId: priya,
          conversationId,
          idempotencyKey: id,
          payload: { text: `queued ${i}` },
        })),
      ),
    );
    const status = async () => {
      const r = await withUser(db, priya, (tx) =>
        tx.select().from(schema.outboxMessages).where(inArray(schema.outboxMessages.id, ids)),
      );
      return r.map((o) => o.status).toSorted();
    };
    adapter.connected = false;
    expect(await gateway.drainOutbox()).toBe(0);
    expect(await status()).toEqual(["queued", "queued"]);

    // Connected, but the link drops on the first send: both rows go back to the queue.
    adapter.connected = true;
    adapter.dropOnSend = true;
    expect(await gateway.drainOutbox()).toBe(0);
    expect(await status()).toEqual(["queued", "queued"]);

    adapter.connected = true;
    expect(await gateway.drainOutbox()).toBe(2);
    expect(await status()).toEqual(["sent", "sent"]);
  });

  it("over the daily soft cap fails proactive rows with daily_cap and still sends replies", async () => {
    const conversationId = enqueued.at(-1)?.[0] ?? "";
    const capped = new Gateway({
      db,
      adapter,
      shard: 3,
      codeHashKey: KEY,
      links: { setupUrl: "https://rift.example.com/start", supportEmail: "help@rift.example.com" },
      recentSenders,
      riftNumber: RIFT,
      enqueueTurn: async () => undefined,
      sendCap: new DailySendCap(() => undefined, { soft: 0, hard: 100, warnAt: 0.8 }),
    });
    const [brief, answer] = [uuidv7(), uuidv7()];
    await withUser(db, priya, (tx) =>
      tx.insert(schema.outboxMessages).values([
        {
          id: brief,
          userId: priya,
          conversationId,
          idempotencyKey: brief,
          payload: { text: "Your morning brief" },
          proactive: true,
        },
        {
          id: answer,
          userId: priya,
          conversationId,
          idempotencyKey: answer,
          payload: { text: "Sure, done." },
        },
      ]),
    );
    expect(await capped.drainOutbox()).toBe(2);
    await capped.stop();
    const rows = await withUser(db, priya, (tx) =>
      tx
        .select()
        .from(schema.outboxMessages)
        .where(inArray(schema.outboxMessages.id, [brief, answer])),
    );
    expect(rows.find((r) => r.id === brief)).toMatchObject({
      status: "failed",
      error: "daily_cap",
    });
    expect(rows.find((r) => r.id === answer)).toMatchObject({ status: "sent" });
    expect(capped.sentToday).toBe(1);
  });

  it("sends a row a gateway claimed and died on, once its 5-minute lease runs out (OT-005)", async () => {
    const conversationId = enqueued.at(-1)?.[0] ?? "";
    const id = uuidv7();
    await withUser(db, priya, (tx) =>
      tx.insert(schema.outboxMessages).values({
        id,
        userId: priya,
        conversationId,
        idempotencyKey: id,
        payload: { text: "Your approval card" },
      }),
    );
    // The gateway before this one claimed it, then crashed before sending.
    expect((await withSystem(db, (tx) => claimOutbox(tx, 3, 10))).map((c) => c.id)).toEqual([id]);
    expect(await gateway.drainOutbox()).toBe(0);
    await seed(inject("adminUrl"), [
      ["set session_replication_role = replica", []], // keeps `outbox_touch` off the backdate
      [
        "update app.outbox_messages set updated_at = now() - interval '6 minutes' where id = $1",
        [id],
      ],
    ]);
    expect(await gateway.drainOutbox()).toBe(1);
    expect(adapter.sent.at(-1)).toMatchObject({
      target: { to: PRIYA },
      message: { text: "Your approval card" },
    });
    const [row] = await withUser(db, priya, (tx) =>
      tx.select().from(schema.outboxMessages).where(eq(schema.outboxMessages.id, id)),
    );
    expect(row).toMatchObject({ status: "sent", attempts: 2, error: null });
  });
});

const rows = () => withUser(db, priya, (tx) => tx.select().from(schema.messages));
const reaction = (from: string, id: string, toRift = true): InboundEvent => ({
  ...event(from, id, "[reacted 👍]"),
  addressedToRift: toRift,
  replyToMessageId: "out-1",
  reaction: { emoji: "👍" },
});

describe("reactions, edits and deletes", () => {
  it("never answers a stranger's reaction, edit or delete with the setup script", async () => {
    const sends = adapter.sent.length;
    await gateway.onInbound(reaction(STRANGER, "sr1"));
    await gateway.onInbound({
      ...event(STRANGER, "se1", "hello?"),
      revision: { kind: "edit", target: "s1" },
    });
    await gateway.onInbound({
      ...event(STRANGER, "sd1", ""),
      revision: { kind: "delete", target: "s1" },
    });
    expect(adapter.sent).toHaveLength(sends);
  });

  it("stores a reaction to Rift as a turn, and one to anything else without a turn", async () => {
    const before = enqueued.length;
    await gateway.onInbound(reaction(PRIYA, "pr1"));
    expect(enqueued).toHaveLength(before + 1);
    await gateway.onInbound(reaction(PRIYA, "pr2", false));
    expect(enqueued).toHaveLength(before + 1);
    expect((await rows()).find((m) => m.channelMessageId === "pr1")).toMatchObject({
      reaction: "👍",
      replyToChannelMessageId: "out-1",
    });
  });

  it("a 👍 is not a yes to the group question (only words are)", async () => {
    await gateway.onMembership(added("g-reacts", PRIYA, [PRIYA]));
    const sends = adapter.sent.length;
    await gateway.onInbound({ ...reaction(PRIYA, "pr3"), text: "yes" });
    expect(adapter.sent).toHaveLength(sends);
    expect(adapter.left).not.toContain("g-reacts");
  });

  it("updates an unanswered message in place, and records an edit of an answered one", async () => {
    await gateway.onInbound(event(PRIYA, "pe1", "dinner at 7"));
    await gateway.onInbound({
      ...event(PRIYA, "pe1-edit", "dinner at 8"),
      revision: { kind: "edit", target: "pe1" },
    });
    let all = await rows();
    expect(all.find((m) => m.channelMessageId === "pe1")?.text).toBe("dinner at 8");
    expect(all.some((m) => m.channelMessageId === "pe1-edit")).toBe(false);

    const original = all.find((m) => m.channelMessageId === "pe1");
    await withUser(db, priya, (tx) =>
      tx
        .update(schema.messages)
        .set({ turnId: uuidv7() })
        .where(eq(schema.messages.id, original?.id ?? "")),
    );
    const before = enqueued.length;
    await gateway.onInbound({
      ...event(PRIYA, "pe1-edit2", "dinner at 9"),
      revision: { kind: "edit", target: "pe1" },
    });
    expect(enqueued).toHaveLength(before + 1);
    all = await rows();
    expect(all.find((m) => m.channelMessageId === "pe1")?.text).toBe("dinner at 8");
    expect(all.find((m) => m.channelMessageId === "pe1-edit2")).toMatchObject({
      text: "dinner at 9",
      revisionOf: "pe1",
    });
  });

  it("redacts a message deleted for everyone and starts no turn", async () => {
    await gateway.onInbound(event(PRIYA, "pd1", "my passport number is …"));
    const before = enqueued.length;
    const sends = adapter.sent.length;
    await gateway.onInbound({
      ...event(PRIYA, "pd1-del", ""),
      revision: { kind: "delete", target: "pd1" },
    });
    const row = (await rows()).find((m) => m.channelMessageId === "pd1");
    expect(row?.text).toBe("");
    expect(row?.deletedAt).not.toBeNull();
    expect(enqueued).toHaveLength(before);
    expect(adapter.sent).toHaveLength(sends);
  });
});

const added = (groupId: string, actor: string, members: string[]) => ({
  channel: "whatsapp" as const,
  shard: 3,
  groupId,
  groupName: "Family",
  action: "added" as const,
  actor,
  participants: [RIFT],
  members: [...members, RIFT],
  at: new Date(),
});

describe("groups (ADR-0002 §7)", () => {
  it("asks the person who added Rift, and joins only after they say yes", async () => {
    await gateway.onMembership(added("g-family", PRIYA, [PRIYA, ARJUN]));
    expect(adapter.sent.at(-1)).toMatchObject({
      target: { to: PRIYA },
      message: { text: expect.stringContaining('You added me to "Family"') },
    });
    const before = enqueued.length;
    await gateway.onInbound({
      ...event(PRIYA, "g1", "@Rift what's for dinner?"),
      groupId: "g-family",
    });
    expect(enqueued).toHaveLength(before); // not confirmed yet: nothing stored, no turn
    await gateway.onInbound(event(PRIYA, "c1", "1"));
    expect(adapter.sent.at(-1)?.message.text).toContain('I\'ll help in "Family"');
    await gateway.onInbound({
      ...event(PRIYA, "g2", "@Rift what's for dinner?"),
      groupId: "g-family",
    });
    expect(enqueued).toHaveLength(before + 1);
    await gateway.onInbound({
      ...event(PRIYA, "g3", "dinner at 8?"),
      groupId: "g-family",
      addressedToRift: false,
    });
    expect(enqueued).toHaveLength(before + 1);
    // Only the message Rift answers is read (later, by timer); never the unaddressed one.
    const mark = adapter.events.length;
    await runTimers(); // read
    await runTimers(); // typing starts
    const group = adapter.events.slice(mark).filter((e) => e.includes("g-family"));
    expect(group).toEqual(["read g-family g2", "composing g-family"]);
  });

  it("gives a member still setting up with no plan of his own the setup line in a group, quoted", async () => {
    const adminUrl = inject("adminUrl");
    const DANIEL = "+99955550041";
    const daniel = await seedUser(adminUrl, "Daniel");
    const kai = await seedUser(adminUrl, "Kai");
    const KAI = "+99955550042";
    await seed(adminUrl, [
      [
        "insert into app.channel_identities (id, user_id, channel, external_id, verified_at) values ($1, $2, 'whatsapp', $3, now()), ($4, $5, 'whatsapp', $6, now())",
        [uuidv7(), daniel, DANIEL, uuidv7(), kai, KAI],
      ],
    ]);
    const settingUp = new Set([daniel, kai]);
    const ownPlan = new Set([kai]); // Kai is setting up too, but on a plan of his own
    const groups = new Gateway({
      db,
      adapter,
      shard: 3,
      codeHashKey: KEY,
      links: { setupUrl: "https://otie.example.com/start", supportEmail: "help@otie.example.com" },
      recentSenders,
      riftNumber: RIFT,
      enqueueTurn: async (c, u) => void enqueued.push([c, u]),
      isSettingUp: async (u) => settingUp.has(u),
      hasOwnPlan: async (u) => ownPlan.has(u),
    });
    await groups.onMembership(added("g-lims", PRIYA, [PRIYA, DANIEL, KAI]));
    await groups.onInbound(event(PRIYA, "lims-yes", "1"));
    const before = enqueued.length;
    await groups.onInbound({ ...event(DANIEL, "lims-d1", "@Otie what's on?"), groupId: "g-lims" });
    expect(enqueued).toHaveLength(before);
    expect(adapter.sent.at(-1)).toMatchObject({
      target: { groupId: "g-lims" },
      message: {
        text: "Your number is linked. Finish setting up in your browser and I'm ready: https://otie.example.com/signin",
        replyTo: "lims-d1",
      },
    });
    // His message is answered: Priya's next turn in the group doesn't pick it up.
    const [d1] = await withUser(db, daniel, (tx) =>
      tx
        .select({ addressed: schema.messages.addressedToRift })
        .from(schema.messages)
        .where(eq(schema.messages.channelMessageId, "lims-d1")),
    );
    expect(d1?.addressed).toBe(false);
    // A reaction of his to Otie's message: no turn and no reply either.
    const sent = adapter.sent.length;
    await groups.onInbound({
      ...event(DANIEL, "lims-d1r", ""),
      groupId: "g-lims",
      replyToMessageId: "out-1",
      reaction: { emoji: "👍" },
    });
    expect(enqueued).toHaveLength(before);
    expect(adapter.sent).toHaveLength(sent);
    await groups.onInbound({ ...event(PRIYA, "lims-p1", "@Otie what's on?"), groupId: "g-lims" });
    expect(enqueued.at(-1)?.[1]).toBe(priya);
    // A member with a plan of his own still gets turns; so does Daniel once he has finished.
    await groups.onInbound({ ...event(KAI, "lims-k1", "@Otie hi"), groupId: "g-lims" });
    expect(enqueued.at(-1)?.[1]).toBe(kai);
    settingUp.delete(daniel);
    await groups.onInbound({ ...event(DANIEL, "lims-d2", "@Otie hi"), groupId: "g-lims" });
    expect(enqueued.at(-1)?.[1]).toBe(daniel);
    await groups.stop();
  });

  it("leaves at once when it can't ask the person who added it", async () => {
    await gateway.onMembership(added("g-strangers", STRANGER, [STRANGER]));
    expect(adapter.left).toContain("g-strangers");
  });

  it("leaves when the person who added it says no", async () => {
    await gateway.onMembership(added("g-school", PRIYA, [PRIYA]));
    await gateway.onInbound(event(PRIYA, "c2", "2"));
    expect(adapter.left).toContain("g-school");
    expect(adapter.sent.at(-1)?.message.text).toContain("I've left");
  });

  it("with groups off, leaves any group, tells the adder privately, and ignores group messages", async () => {
    const off = new Gateway({
      db,
      adapter,
      shard: 3,
      codeHashKey: KEY,
      links: { setupUrl: "https://otie.example.com/start", supportEmail: "help@otie.example.com" },
      recentSenders,
      riftNumber: RIFT,
      enqueueTurn: async (c, u) => void enqueued.push([c, u]),
      groups: false,
    });
    const sends = adapter.sent.length;
    await off.onMembership(added("g-off", PRIYA, [PRIYA]));
    expect(adapter.left).toContain("g-off");
    expect(adapter.sent.slice(sends)).toEqual([
      expect.objectContaining({
        target: expect.objectContaining({ to: PRIYA }),
        message: expect.objectContaining({ text: NO_GROUPS_REPLY('"Family"') }),
      }),
    ]);
    // Someone who never messaged Otie isn't told; Otie still leaves.
    await off.onMembership(added("g-off-2", STRANGER, [STRANGER]));
    expect(adapter.left).toContain("g-off-2");
    expect(adapter.sent).toHaveLength(sends + 1);
    // A message from a group it is somehow still in: no turn, nothing sent.
    const turns = enqueued.length;
    await off.onInbound({ ...event(PRIYA, "off-g1", "@Otie hi"), groupId: "g-off" });
    expect(enqueued).toHaveLength(turns);
    expect(adapter.sent).toHaveLength(sends + 1);
    await off.stop();
  });

  it("records members leaving, and Rift being removed", async () => {
    await gateway.onMembership({
      ...added("g-family", ARJUN, [PRIYA]),
      action: "removed",
      participants: [ARJUN],
    });
    await gateway.onMembership({
      ...added("g-family", PRIYA, [PRIYA]),
      action: "removed",
      participants: [RIFT],
    });
    const [family] = await withUser(db, priya, (tx) =>
      tx.select().from(schema.chatGroups).where(eq(schema.chatGroups.externalId, "g-family")),
    );
    expect(family?.leftAt).not.toBeNull();
    const members = await withUser(db, priya, (tx) => tx.select().from(schema.chatGroupMembers));
    expect(members.find((m) => m.externalId === ARJUN)?.leftAt).not.toBeNull();
  });
});

const adminUrlOf = () => inject("adminUrl");
const codeHashOf = (c: string) => hashCode(c, KEY);

describe("linking WhatsApp in Otie sign-up (ADR-0015)", () => {
  it("answers an expired code, a number that is someone else's, and a wrong code", async () => {
    const lin = await seedUser(adminUrlOf(), "Lin");
    await withUser(db, lin, (tx) =>
      issueLinkCode(tx, { id: uuidv7(), codeHash: codeHashOf("AAAABBBB"), ttlSeconds: 900 }),
    );
    // Priya's number is already linked to Priya.
    await gateway.onInbound(event(PRIYA, "l1", "Hi Otie, link my family. Code OT-AAAA-BBBB"));
    expect(adapter.sent.at(-1)).toMatchObject({
      target: { to: PRIYA },
      message: { text: LINK_REPLIES.taken },
    });
    await withUser(db, lin, (tx) =>
      issueLinkCode(tx, { id: uuidv7(), codeHash: codeHashOf("CCCCDDDD"), ttlSeconds: 900 }),
    );
    await seed(adminUrlOf(), [
      [
        "update app.link_codes set created_at = now() - interval '20 minutes', expires_at = now() - interval '5 minutes' where code_hash = $1",
        [codeHashOf("CCCCDDDD")],
      ],
    ]);
    await gateway.onInbound(
      event("+99955550031", "l2", "Hi Otie, link my family. Code OT-CCCC-DDDD"),
    );
    expect(adapter.sent.at(-1)?.message.text).toBe(LINK_REPLIES.expired);
    await gateway.onInbound(
      event("+99955550032", "l3", "Hi Otie, link my family. Code OT-EEEE-FFFF"),
    );
    expect(adapter.sent.at(-1)?.message.text).toBe(LINK_REPLIES.unknown);
  });

  it("sends someone still setting up back to the portal instead of starting a turn", async () => {
    const setup = new Gateway({
      db,
      adapter,
      shard: 3,
      codeHashKey: KEY,
      links: { setupUrl: "https://otie.example.com/start", supportEmail: "help@otie.example.com" },
      recentSenders,
      riftNumber: RIFT,
      enqueueTurn: async (c, u) => void enqueued.push([c, u]),
      isSettingUp: async () => true,
    });
    const before = enqueued.length;
    await setup.onInbound(event(PRIYA, "su1", "what's on this week?"));
    expect(enqueued).toHaveLength(before);
    expect(adapter.sent.at(-1)?.message.text).toContain("https://otie.example.com/signin");
    await setup.stop();
  });

  it("answers someone whose plan is signed out with a fresh reconnect link, not a turn (OT-052)", async () => {
    // Someone signed out with no other plan who messages Otie gets a link back, not silence.
    const signedOut = new Gateway({
      db,
      adapter,
      shard: 3,
      codeHashKey: KEY,
      links: { setupUrl: "https://otie.example.com/start", supportEmail: "help@otie.example.com" },
      recentSenders,
      riftNumber: RIFT,
      enqueueTurn: async (c, u) => void enqueued.push([c, u]),
      hasAiPlan: async () => false,
      connectLinks: { baseUrl: "https://otie.example.com", key: KEY },
    });
    const before = enqueued.length;
    await signedOut.onInbound(event(PRIYA, "so1", "hi, send me the link"));
    expect(enqueued).toHaveLength(before);
    expect(adapter.sent.at(-1)).toMatchObject({ target: { to: PRIYA } });
    expect(adapter.sent.at(-1)?.message.text).toMatch(
      /I need your AI account connected .*https:\/\/otie\.example\.com\/c\/\S+$/,
    );
    await signedOut.stop();
  });
});

describe("an expired invite (Flow E6)", () => {
  it("lets the parent send a new link in one tap", async () => {
    const adminUrl = inject("adminUrl");
    const conversationId = enqueued.find(([, u]) => u === priya)?.[0] ?? "";
    await withUser(db, priya, (tx) => ensureMyHousehold(tx));
    const token = randomBytes(32).toString("base64url");
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const inviteId = uuidv7();
    await withUser(db, priya, (tx) =>
      createHouseholdInvite(tx, {
        id: inviteId,
        tokenHash,
        role: "co_admin",
        inviteeName: "Arjun",
        memberId: null,
        ttlSeconds: 7 * 24 * 3600,
      }),
    );
    await seed(adminUrl, [
      [
        "update app.household_invites set created_at = now() - interval '8 days', expires_at = now() - interval '1 day' where id = $1",
        [inviteId],
      ],
    ]);
    expect(
      await withSystem(db, (tx) =>
        askInviteRenewal(tx, {
          tokenHash,
          outboxId: uuidv7(),
          payload: {
            text: "Arjun tried an invite that expired. Send a new link?",
            choices: [
              { id: "send", label: "Send new link" },
              { id: "not-now", label: "Not now" },
            ],
          },
        }),
      ),
    ).toBe(true);
    expect(conversationId).not.toBe("");
    await gateway.drainOutbox();
    expect(adapter.sent.at(-1)).toMatchObject({
      target: { to: PRIYA },
      message: { text: expect.stringContaining("Arjun tried an invite that expired") },
    });

    const before = enqueued.length;
    await gateway.onInbound(event(PRIYA, "e6-1", "Send new link"));
    expect(enqueued).toHaveLength(before);
    const reply = adapter.sent.at(-1)?.message.text ?? "";
    expect(reply).toContain("Here is Arjun's new link, valid 7 days");
    const link = /https:\/\/rift\.example\.com\/join\/([\w-]+)/.exec(reply);
    expect(link).not.toBeNull();
    const fresh = createHash("sha256")
      .update(link?.[1] ?? "")
      .digest("hex");
    expect((await withSystem(db, (tx) => householdInvitePreview(tx, fresh)))?.status).toBe("valid");
    expect((await withSystem(db, (tx) => householdInvitePreview(tx, tokenHash)))?.status).toBe(
      "revoked",
    );
    // Answered: "Send new link" again is just a message for Otie.
    await gateway.onInbound(event(PRIYA, "e6-2", "Send new link"));
    expect(enqueued).toHaveLength(before + 1);
  });

  it("leaves a later short answer to Otie when something else was said after the question", async () => {
    const adminUrl = inject("adminUrl");
    const token = randomBytes(32).toString("base64url");
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const inviteId = uuidv7();
    await withUser(db, priya, (tx) =>
      createHouseholdInvite(tx, {
        id: inviteId,
        tokenHash,
        role: "child",
        inviteeName: "Mia",
        memberId: null,
        ttlSeconds: 7 * 24 * 3600,
      }),
    );
    await seed(adminUrl, [
      [
        "update app.household_invites set created_at = now() - interval '8 days', expires_at = now() - interval '1 day' where id = $1",
        [inviteId],
      ],
    ]);
    await withSystem(db, (tx) =>
      askInviteRenewal(tx, {
        tokenHash,
        outboxId: uuidv7(),
        payload: { text: "Mia tried an invite that expired. Send a new link?" },
      }),
    );
    await gateway.drainOutbox();
    const conversationId = enqueued.find(([, u]) => u === priya)?.[0] ?? "";
    await withUser(db, priya, (tx) =>
      tx.insert(schema.outboxMessages).values({
        id: uuidv7(),
        userId: priya,
        conversationId,
        idempotencyKey: uuidv7(),
        payload: { text: "Shall I set it for 6pm?" },
      }),
    );
    await gateway.drainOutbox();
    const before = enqueued.length;
    // ("send" rather than "yes": an earlier test left Priya a pending group question.)
    await gateway.onInbound(event(PRIYA, "e6-short", "send"));
    expect(enqueued).toHaveLength(before + 1);
    expect((await withSystem(db, (tx) => householdInvitePreview(tx, tokenHash)))?.status).toBe(
      "expired",
    );
  });
});

describe("summary replies", () => {
  it("answers 'stop summaries' itself: no turn now, and no later turn picks it up", async () => {
    await withUser(db, priya, (tx) => ensureMyHousehold(tx));
    const turns = enqueued.length;
    await gateway.onInbound(event(PRIYA, "sum-stop-1", "Stop summaries"));
    expect(enqueued).toHaveLength(turns);
    expect(adapter.sent.at(-1)?.message.text).toMatch(/no more daily summaries/);
    const [row] = await withUser(db, priya, (tx) =>
      tx
        .select({ addressed: schema.messages.addressedToRift, turnId: schema.messages.turnId })
        .from(schema.messages)
        .where(eq(schema.messages.channelMessageId, "sum-stop-1")),
    );
    expect(row).toEqual({ addressed: false, turnId: null });
  });

  it("answers 'page' itself: no turn now, and no later turn picks it up", async () => {
    const conversationId = enqueued.find(([, u]) => u === priya)?.[0] ?? "";
    const routineId = uuidv7();
    const runId = uuidv7();
    await seed(inject("adminUrl"), [
      [
        `insert into app.routines (id, user_id, template_slug, template_version, name, time_zone, manifest, status)
         values ($1, $2, 'daily-summary', 1, 'Daily summary', 'Asia/Singapore', '{}', 'active')`,
        [routineId, priya],
      ],
      [
        `insert into app.routine_runs (id, routine_id, user_id, scheduled_for, template_version, outcome, result)
         values ($1, $2, $3, now(), 1, 'result', $4)`,
        [runId, routineId, priya, JSON.stringify({ v: 1, title: "Your day", sections: [] })],
      ],
      [
        `insert into app.outbox_messages (id, user_id, conversation_id, idempotency_key, payload, status, run_id)
         values ($1, $2, $3, $4, '{"text":"Your day"}', 'sent', $5)`,
        [uuidv7(), priya, conversationId, `run:${runId}`, runId],
      ],
    ]);
    const paged = new Gateway({
      db,
      adapter,
      shard: 3,
      codeHashKey: KEY,
      links: { setupUrl: "https://otie.example.com/start", supportEmail: "help@otie.example.com" },
      recentSenders,
      riftNumber: RIFT,
      enqueueTurn: async (c, u) => void enqueued.push([c, u]),
      pageBaseUrl: "https://otie.example.com",
    });
    const turns = enqueued.length;
    await paged.onInbound(event(PRIYA, "page-1", "page"));
    expect(enqueued).toHaveLength(turns);
    expect(adapter.sent.at(-1)?.message.text).toMatch(
      /^Here it is: https:\/\/otie\.example\.com\/p\//,
    );
    const [row] = await withUser(db, priya, (tx) =>
      tx
        .select({ addressed: schema.messages.addressedToRift, turnId: schema.messages.turnId })
        .from(schema.messages)
        .where(eq(schema.messages.channelMessageId, "page-1")),
    );
    expect(row).toEqual({ addressed: false, turnId: null });
    await paged.stop();
  });
});

describe("Family Week handovers (ADR-0022)", () => {
  it("takes a slot on an explicit answer, tells both, and ignores 'ok'", async () => {
    const adminUrl = inject("adminUrl");
    const DEV = "+99955550010";
    const dev = await seedUser(adminUrl, "Dev Kumar");
    const household = await withUser(db, priya, (tx) => ensureMyHousehold(tx));
    const devMember = uuidv7();
    await seed(adminUrl, [
      [
        "insert into app.channel_identities (id, user_id, channel, external_id, verified_at) values ($1, $2, 'whatsapp', $3, now())",
        [uuidv7(), dev, DEV],
      ],
      [
        "insert into app.household_members (id, household_id, user_id, role) values ($1, $2, $3, 'child')",
        [devMember, household, dev],
      ],
      [
        `insert into app.connected_accounts (id, user_id, provider, provider_account_id, email, toolkit, external_account_id, sharing, scopes)
         values ($1, $2, 'composio', 'ca_week', 'priya.week@example.com', 'googlecalendar', 'ca_week', 'family_items', '{}')`,
        [uuidv7(), priya],
      ],
    ]);
    await gateway.onInbound(event(DEV, "hand-0", "hi")); // Dev has messaged Otie
    const window = [new Date(Date.now() - 864e5), new Date(Date.now() + 8 * 864e5)] as const;
    const start = new Date(Date.now() + 2 * 864e5);
    await withUser(db, priya, (tx) =>
      storeWeekAccount(tx, {
        toolkit: "googlecalendar",
        account: "priya.week@example.com",
        from: window[0],
        to: window[1],
        ok: true,
        events: [
          {
            id: "pickup",
            title: "Swim pickup",
            location: null,
            startsAt: start,
            endsAt: new Date(start.getTime() + 1_800_000),
            allDay: false,
          },
        ],
      }),
    );
    const [item] = await withUser(db, priya, (tx) => weekItems(tx, ...window));
    expect(
      await withUser(db, priya, (tx) =>
        askWeekHandover(tx, {
          id: uuidv7(),
          itemId: item?.id ?? "",
          toMemberId: devMember,
          outboxId: uuidv7(),
          payload: handoverAskMessage("Priya", "Priya", "Swim pickup", "Thu, 4pm"),
        }),
      ),
    ).toBe("asked");
    await gateway.drainOutbox();
    expect(adapter.sent.at(-1)).toMatchObject({
      target: { to: DEV },
      message: { text: expect.stringContaining("Can you take it?") },
    });

    // "ok" is not an answer: it goes to Otie as a message.
    const before = enqueued.length;
    await gateway.onInbound(event(DEV, "hand-1", "ok"));
    expect(enqueued).toHaveLength(before + 1);
    // The button's label always counts.
    await gateway.onInbound(event(DEV, "hand-2", "Take it"));
    expect(adapter.sent.at(-1)?.message.text).toMatch(/^Done\. “Swim pickup” is yours now/);
    await gateway.drainOutbox();
    expect(adapter.sent.at(-1)).toMatchObject({
      target: { to: PRIYA },
      message: { text: expect.stringMatching(/^Dev took “Swim pickup”/) },
    });
    const [after] = await withUser(db, priya, (tx) => weekItems(tx, ...window));
    expect(after?.ownerMemberId).toBe(devMember);
    // Answered: "Take it" again is just a message for Otie.
    const n = enqueued.length;
    await gateway.onInbound(event(DEV, "hand-3", "Take it"));
    expect(enqueued).toHaveLength(n + 1);

    // "I'll take it" the other way round: Priya asks Dev (the owner now) for it; Dev decides.
    const priyaMember = await withUser(db, priya, async (tx) => {
      const [m] = await tx
        .select({ id: schema.householdMembers.id })
        .from(schema.householdMembers)
        .where(eq(schema.householdMembers.userId, priya));
      return m?.id ?? "";
    });
    expect(
      await withUser(db, priya, (tx) =>
        askWeekHandover(tx, {
          id: uuidv7(),
          itemId: item?.id ?? "",
          toMemberId: priyaMember,
          outboxId: uuidv7(),
          payload: handoverTakeMessage("Priya", "Swim pickup", "Thu, 4pm"),
        }),
      ),
    ).toBe("asked");
    // The other ask's button doesn't count here.
    const m = enqueued.length;
    await gateway.onInbound(event(DEV, "hand-4", "Take it"));
    expect(enqueued).toHaveLength(m + 1);
    await gateway.onInbound(event(DEV, "hand-5", "Give it"));
    expect(adapter.sent.at(-1)?.message.text).toMatch(/^Done\. “Swim pickup” is Priya's now/);
    await gateway.drainOutbox();
    expect(adapter.sent.at(-1)).toMatchObject({
      target: { to: PRIYA },
      message: { text: expect.stringMatching(/^Dev gave you “Swim pickup”/) },
    });
    const [back] = await withUser(db, priya, (tx) => weekItems(tx, ...window));
    expect(back?.ownerMemberId).toBe(priyaMember);
    // It's on Priya's calendar, not Dev's: his "Give it" recorded no approval for removing it.
    const devAnswers = () =>
      withUser(db, dev, (tx) =>
        tx
          .select({
            state: schema.approvalRequests.state,
            decidedVia: schema.approvalRequests.decidedVia,
            capability: schema.approvalRequests.capability,
            preview: schema.approvalRequests.preview,
          })
          .from(schema.approvalRequests)
          .where(eq(schema.approvalRequests.tool, "family_week_answer_handover")),
      );
    expect(await devAnswers()).toEqual([]);

    // "I'll take it" for an event on Dev's own calendar: the ask says it comes off his calendar,
    // and his answer (a short "yes" right after it counts like "Give it") is recorded as his
    // approval for removing exactly that event, answered in chat.
    await seed(adminUrl, [
      [
        `insert into app.connected_accounts (id, user_id, provider, provider_account_id, email, toolkit, external_account_id, sharing, scopes)
         values ($1, $2, 'composio', 'ca_week_dev', 'dev.week@example.com', 'googlecalendar', 'ca_week_dev', 'family_items', '{}')`,
        [uuidv7(), dev],
      ],
    ]);
    await withUser(db, dev, (tx) =>
      storeWeekAccount(tx, {
        toolkit: "googlecalendar",
        account: "dev.week@example.com",
        from: window[0],
        to: window[1],
        ok: true,
        events: [
          {
            id: "dev-practice",
            title: "Football practice",
            location: null,
            startsAt: start,
            endsAt: new Date(start.getTime() + 3_600_000),
            allDay: false,
          },
        ],
      }),
    );
    const practice = (await withUser(db, priya, (tx) => weekItems(tx, ...window))).find(
      (i) => i.title === "Football practice",
    );
    expect(practice).toMatchObject({ ownerMemberId: devMember, sourceMemberId: devMember });
    expect(
      await withUser(db, priya, (tx) =>
        askWeekHandover(tx, {
          id: uuidv7(),
          itemId: practice?.id ?? "",
          toMemberId: priyaMember,
          outboxId: uuidv7(),
          payload: handoverTakeMessage("Priya", "Football practice", "Thu, 4pm", true),
        }),
      ),
    ).toBe("asked");
    await gateway.drainOutbox();
    expect(adapter.sent.at(-1)).toMatchObject({
      target: { to: DEV },
      message: { text: expect.stringContaining("it moves from your calendar to theirs") },
    });
    await gateway.onInbound(event(DEV, "hand-6", "yes"));
    expect(adapter.sent.at(-1)?.message.text).toMatch(/^Done\. “Football practice” is Priya's now/);
    expect(await devAnswers()).toEqual([
      {
        state: "executed",
        decidedVia: "chat",
        capability: "calendar.delete_own",
        preview: expect.objectContaining({
          card: "🔁 Give “Football practice” to Priya? It moves to their calendar and comes off yours.",
        }),
      },
    ]);
  });
});

describe("wake on the first message (ADR-0016 §8)", () => {
  it("starts the box before storing or enqueuing, and never waits for it", async () => {
    const order: string[] = [];
    const woken: Array<{ from: string; need: unknown }> = [];
    const waking = new Gateway({
      db,
      adapter: new FakeAdapter(replyFirstGate(db, recentSenders)),
      shard: 3,
      codeHashKey: KEY,
      links: { setupUrl: "https://rift.example.com/start", supportEmail: "help@rift.example.com" },
      recentSenders,
      riftNumber: RIFT,
      enqueueTurn: async () => void order.push("enqueue"),
      waker: new BoxWaker({
        debounceMs: 0,
        // A cold start that never finishes: the inbound path must not wait for it.
        wake: (target, need) => {
          order.push("wake");
          woken.push({ from: target.from, need });
          return new Promise(() => undefined);
        },
      }),
      presence: { setTimer: () => 0, clearTimer: () => undefined },
    });
    await waking.onInbound(event(PRIYA, "w1", "what's on tomorrow?"));
    expect(order).toEqual(["wake", "enqueue"]);
    expect(woken).toEqual([{ from: PRIYA, need: { work: "chat" } }]);
    // A shortcut answered with a fixed reply never wakes a box.
    await waking.onInbound(event(PRIYA, "w2", "page"));
    expect(woken).toHaveLength(1);
    await waking.stop();
  });
});

describe("pasted passwords (ADR-0017, ADR-0025)", () => {
  const CANARY = "Tiger#2026x";

  it("refuses a pasted password: scrubbed before storage, no turn, the Vault link instead", async () => {
    const turns = enqueued.length;
    await gateway.onInbound(event(PRIYA, "pw-1", `Aarav's SLS password is ${CANARY}`));
    expect(enqueued).toHaveLength(turns);
    expect(adapter.sent.at(-1)?.message.text).toMatch(
      /^I don't take passwords or codes in chat, so I've removed it from what I keep\..*\nhttps:\/\/rift\.example\.com\/vault\/add\n/s,
    );
    const stored = (await rows()).find((m) => m.channelMessageId === "pw-1");
    expect(stored?.text).toBe("Aarav's SLS password is [hidden: password]");
    expect(stored?.turnId).toBeNull();
    expect(JSON.stringify(await rows())).not.toContain(CANARY);
  });

  it("a card number or a one-time code alone gets its own words, not the Vault copy", async () => {
    await gateway.onInbound(event(PRIYA, "pw-card", "pay with 4242 4242 4242 4242 exp 12/28"));
    expect(adapter.sent.at(-1)?.message.text).toMatch(/^I don't take card numbers in chat/);
    expect(adapter.sent.at(-1)?.message.text).not.toMatch(/Vault|password/);
    await gateway.onInbound(event(PRIYA, "pw-otp", "the code they sent me is 482913"));
    expect(adapter.sent.at(-1)?.message.text).toMatch(/^I don't take one-time codes in chat/);
    const stored = (await rows()).find((m) => m.channelMessageId === "pw-otp");
    expect(stored?.text).toBe("the code they sent me is [hidden: code]");
  });

  it("scrubs an edit that adds a password, and leaves ordinary school chat alone", async () => {
    await gateway.onInbound(event(PRIYA, "pw-2", "Class 4B is in room 201"));
    const turns = enqueued.length;
    await gateway.onInbound({
      ...event(PRIYA, "pw-2-edit", `pw: ${CANARY}`),
      revision: { kind: "edit", target: "pw-2" },
    });
    expect(enqueued).toHaveLength(turns);
    const all = await rows();
    expect(all.find((m) => m.channelMessageId === "pw-2")?.text).toBe("pw: [hidden: password]");
    expect(JSON.stringify(all)).not.toContain(CANARY);
    await gateway.onInbound(event(PRIYA, "pw-3", "PE on 12 Nov, bring the kit"));
    expect(enqueued).toHaveLength(turns + 1);
  });
});

describe("a forward and the note sent with it (OT-003)", () => {
  it("lets a forward's turn wait for the note sent with it, and starts plain messages at once (OT-003)", async () => {
    const before = enqueued.length;
    await gateway.onInbound({
      ...event(PRIYA, "fw-1", "PTM on Friday 6 Nov, 3pm. Please confirm by Wednesday."),
      forwarded: true,
    });
    expect(enqueued.slice(before)).toHaveLength(1);
    expect(waited).toEqual([enqueued.at(-1)?.[0]]);
    await gateway.onInbound(event(PRIYA, "fw-2", "can you sort this out?"));
    expect(enqueued.slice(before)).toHaveLength(2);
    expect(waited).toHaveLength(1);
  });

  it("waits a forward's turn a few seconds, configurable, and never a plain message's", () => {
    expect(FORWARD_WAIT_SECONDS).toBeGreaterThanOrEqual(2);
    expect(turnDelaySeconds(true, 0, FORWARD_WAIT_SECONDS)).toBe(FORWARD_WAIT_SECONDS);
    expect(turnDelaySeconds(false, 0, FORWARD_WAIT_SECONDS)).toBe(0);
    expect(turnDelaySeconds(undefined, 0, 5)).toBe(0);
    expect(turnDelaySeconds(true, 0, 0)).toBe(0); // TURN_FORWARD_WAIT_SECONDS=0 turns it off
    expect(turnDelaySeconds(true, 4, 2)).toBe(4);
  });

  it("reads TURN_FORWARD_WAIT_SECONDS, and a blank or bad value is the default, never 0", () => {
    const fallback = { seconds: FORWARD_WAIT_SECONDS, invalid: false };
    expect(parseForwardWait(undefined)).toEqual(fallback);
    expect(parseForwardWait("")).toEqual(fallback);
    expect(parseForwardWait("  ")).toEqual(fallback);
    expect(parseForwardWait("0")).toEqual({ seconds: 0, invalid: false });
    expect(parseForwardWait(" 5 ")).toEqual({ seconds: 5, invalid: false });
    expect(parseForwardWait("soon")).toEqual({ seconds: FORWARD_WAIT_SECONDS, invalid: true });
    expect(parseForwardWait("-1")).toEqual({ seconds: FORWARD_WAIT_SECONDS, invalid: true });
    expect(parseForwardWait("30")).toEqual({ seconds: 30, invalid: false });
    // Milliseconds by mistake would hold every forward for minutes.
    expect(parseForwardWait("3000")).toEqual({ seconds: FORWARD_WAIT_SECONDS, invalid: true });
  });
});

describe("STOP and START (OT-002, ADR-0002 §3)", () => {
  const KAVYA = "+99955550060";
  let kavya = "";
  let conversationId = "";
  const queue = async (texts: Array<[string, boolean]>) => {
    const ids = texts.map(() => uuidv7());
    await withUser(db, kavya, (tx) =>
      tx.insert(schema.outboxMessages).values(
        texts.map(([text, proactive], i) => ({
          id: ids[i] ?? "",
          userId: kavya,
          conversationId,
          idempotencyKey: ids[i] ?? "",
          payload: { text },
          proactive,
        })),
      ),
    );
    return ids;
  };
  const outbox = (ids: string[]) =>
    withUser(db, kavya, (tx) =>
      tx.select().from(schema.outboxMessages).where(inArray(schema.outboxMessages.id, ids)),
    );
  const sentTo = () => adapter.sent.filter((s) => s.target.to === KAVYA).map((s) => s.message.text);

  beforeAll(async () => {
    kavya = await seedUser(inject("adminUrl"), "Kavya");
    await seed(inject("adminUrl"), [
      [
        "insert into app.channel_identities (id, user_id, channel, external_id, verified_at) values ($1, $2, 'whatsapp', $3, now())",
        [uuidv7(), kavya, KAVYA],
      ],
    ]);
    await gateway.onInbound(event(KAVYA, "k-1", "hi"));
    conversationId = enqueued.at(-1)?.[0] ?? "";
  });

  it("STOP: one confirmation saying how to undo it, and no turn", async () => {
    // A forwarded "STOP" is someone else's words: an ordinary message, not an opt-out.
    const fwdTurns = enqueued.length;
    await gateway.onInbound({ ...event(KAVYA, "k-fwd", "STOP"), forwarded: true });
    expect(enqueued).toHaveLength(fwdTurns + 1);
    const turns = enqueued.length;
    const before = sentTo().length;
    await gateway.onInbound(event(KAVYA, "k-stop", "STOP"));
    expect(enqueued).toHaveLength(turns);
    expect(sentTo().slice(before)).toEqual([expect.stringMatching(/START/)]);
  });

  it("drops every queued message to an opted-out number, proactive or not, with a reason", async () => {
    const ids = await queue([
      ["Reminder: call mum", true],
      ["Your daily summary", true],
      ["Sure, done.", false],
    ]);
    const before = sentTo().length;
    await gateway.drainOutbox(); // other tests' rows may go out too
    expect(sentTo()).toHaveLength(before);
    expect((await outbox(ids)).map((r) => [r.status, r.error])).toEqual([
      ["blocked", "opted_out"],
      ["blocked", "opted_out"],
      ["blocked", "opted_out"],
    ]);
  });

  it("the send gate itself refuses an opted-out number, even one that just wrote", async () => {
    // The gateway's shared senders list has Kavya: she sent STOP a moment ago.
    expect(recentSenders.has(KAVYA)).toBe(true);
    const gate = replyFirstGate(db, recentSenders);
    const decision = { allowed: false, reason: "opted_out" };
    expect(await gate({ channel: "whatsapp", shard: 3, to: KAVYA })).toEqual(decision);
    expect(
      await replyFirstGate(db, new RecentSenders())({ channel: "whatsapp", shard: 3, to: KAVYA }),
    ).toEqual(decision);
    // While the gateway sends its own answer, only that one message gets through, no other.
    const to = { channel: "whatsapp" as const, shard: 3, to: KAVYA };
    await recentSenders.optReply("k-x:opt", async () => {
      expect(await gate(to, "k-x:opt")).toEqual({ allowed: true });
      expect(await gate(to, "run:reminder")).toEqual(decision);
      expect(await gate(to)).toEqual(decision);
    });
    expect(await gate(to, "k-x:opt")).toEqual(decision);
  });

  it("anything else while opted out: one short reminder a day, no turn, nothing stored", async () => {
    const turns = enqueued.length;
    const before = sentTo().length;
    await gateway.onInbound(event(KAVYA, "k-2", "what's on today?"));
    await gateway.onInbound(event(KAVYA, "k-3", "hello?"));
    // An edit of a message Otie already answered: not stored, no turn.
    await gateway.onInbound({
      ...event(KAVYA, "k-1-edit", "hi, what's on tomorrow?"),
      revision: { kind: "edit", target: "k-1" },
    });
    expect(enqueued).toHaveLength(turns);
    expect(sentTo().slice(before)).toEqual([expect.stringMatching(/START/)]);
    const stored = await withUser(db, kavya, (tx) => tx.select().from(schema.messages));
    expect(stored.map((m) => m.channelMessageId)).not.toContain("k-2");
    expect(stored.map((m) => m.text)).not.toContain("hi, what's on tomorrow?");
  });

  it("leaves a group an opted-out person adds it to, without asking them", async () => {
    const before = sentTo().length;
    await gateway.onMembership(added("g-kavya", KAVYA, [KAVYA]));
    expect(adapter.left).toContain("g-kavya");
    expect(sentTo()).toHaveLength(before);
  });

  it("START opts back in: one confirmation, and messages flow again", async () => {
    // Fell due while the gateway was disconnected: dropped by START, never sent as a burst.
    const held = await queue([["Your daily summary (held)", true]]);
    const before = sentTo().length;
    await gateway.onInbound(event(KAVYA, "k-start", "start"));
    expect(sentTo().slice(before)).toEqual([expect.stringMatching(/back/i)]);
    expect((await outbox(held)).map((r) => [r.status, r.error])).toEqual([
      ["blocked", "opted_out"],
    ]);
    // A redelivered START is not an ordinary message: no turn, no second reply.
    const turnsNow = enqueued.length;
    await gateway.onInbound(event(KAVYA, "k-start", "start"));
    expect(enqueued).toHaveLength(turnsNow);
    expect(sentTo().slice(before)).toHaveLength(1);
    const gate = replyFirstGate(db, new RecentSenders());
    expect(await gate({ channel: "whatsapp", shard: 3, to: KAVYA })).toEqual({ allowed: true });
    const ids = await queue([["Reminder: pick up Aarav", true]]);
    await gateway.drainOutbox();
    expect((await outbox(ids))[0]?.status).toBe("sent");
    expect(sentTo().at(-1)).toBe("Reminder: pick up Aarav");
    // "start" from someone who never stopped is an ordinary message.
    const turns = enqueued.length;
    await gateway.onInbound(event(KAVYA, "k-start-2", "start"));
    expect(enqueued).toHaveLength(turns + 1);
    // START (ordinary) → STOP → that START redelivered: still opted out.
    await gateway.onInbound(event(KAVYA, "k-stop-2", "stop"));
    await gateway.onInbound(event(KAVYA, "k-start-2", "start"));
    expect(await gate({ channel: "whatsapp", shard: 3, to: KAVYA })).toEqual({
      allowed: false,
      reason: "opted_out",
    });
    // A START sent before that STOP, never seen by this process (restart): still opted out.
    const sent = sentTo().length;
    await gateway.onInbound({
      ...event(KAVYA, "k-start-old", "START"),
      receivedAt: new Date(Date.now() - 60_000),
    });
    expect(sentTo()).toHaveLength(sent);
    expect(await gate({ channel: "whatsapp", shard: 3, to: KAVYA })).toEqual({
      allowed: false,
      reason: "opted_out",
    });
    // Same second (WhatsApp times are whole seconds): STOP then START delivered out of order, the
    // START carrying the STOP's own time, is stale, never a reason to send again (review bot on #78).
    const tie = new Date(Math.floor(Date.now() / 1000) * 1000 + 90_000);
    await gateway.onInbound({ ...event(KAVYA, "k-stop-tie", "stop"), receivedAt: tie });
    await gateway.onInbound({ ...event(KAVYA, "k-start-tie", "start"), receivedAt: tie });
    expect(await gate({ channel: "whatsapp", shard: 3, to: KAVYA })).toEqual({
      allowed: false,
      reason: "opted_out",
    });
    // Out of order on one connection: STOP, a later STOP, then a START sent between them. The
    // later STOP is the one in force, so that START can't undo it (review bot on #78).
    await gateway.onInbound({
      ...event(KAVYA, "k-stop-3", "stop"),
      receivedAt: new Date(Date.now() + 60_000),
    });
    await gateway.onInbound({
      ...event(KAVYA, "k-start-between", "start"),
      receivedAt: new Date(Date.now() + 30_000),
    });
    expect(await gate({ channel: "whatsapp", shard: 3, to: KAVYA })).toEqual({
      allowed: false,
      reason: "opted_out",
    });
  });

  it("a stranger's STOP gets no reply at all", async () => {
    const before = adapter.sent.length;
    await gateway.onInbound(event("+99955550061", "x-stop", "stop"));
    expect(adapter.sent).toHaveLength(before);
  });
});
