import { EventEmitter } from "node:events";
import type { BaileysEventMap, Contact, WAMessage } from "baileys";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OutboundPacer } from "../rate-limit.js";
import type { SendDecision } from "../reply-first.js";
import type { DropReason, InboundPolicy } from "./inbound-filter.js";
import type { InboundEvent, MembershipEvent, SendTarget } from "../types.js";
import { BaileysAdapter, STABLE_CONNECTION_MS, type WhatsAppConnectionState } from "./adapter.js";
import { createAuthState, InMemoryKeyValueStore } from "./auth-store.js";
import { ReplyFirstViolation } from "./errors.js";
import type { SocketInit, WhatsAppSocket } from "./socket.js";

// Fictional numbers only (AGENTS.md): libphonenumber example numbers, because senders must pass
// normalisation (+999 is not a valid number there); the pure filter tests use +999.
const TARGET: SendTarget = { channel: "whatsapp", shard: 0, to: "+6581234567" };
/** Connect time used by every adapter here (Unix seconds); inbound messages are after it. */
const CONNECTED_AT = 1_790_000_000;

class FakeSocket implements WhatsAppSocket {
  readonly emitter = new EventEmitter();
  readonly ev = {
    on: <T extends keyof BaileysEventMap>(
      event: T,
      listener: (arg: BaileysEventMap[T]) => void,
    ) => {
      this.emitter.on(event, listener);
    },
  };
  user: Contact | undefined = { id: "99912345678:3@s.whatsapp.net", lid: "900000000000001@lid" };
  private n = 0;
  readonly sendMessage = vi.fn((jid: string, _content: { text: string }) =>
    Promise.resolve({ key: { remoteJid: jid, id: `OUT${++this.n}`, fromMe: true } } as WAMessage),
  );
  readonly readMessages = vi.fn(() => Promise.resolve());
  readonly groupMetadata = vi.fn((id: string) =>
    Promise.resolve({
      id,
      owner: undefined,
      subject: "Tan family",
      participants: [
        { id: "6581234567@s.whatsapp.net" },
        { id: "111@lid", phoneNumber: "6581234568@s.whatsapp.net" },
      ],
    }),
  );
  readonly groupLeave = vi.fn(() => Promise.resolve());
  readonly sendPresenceUpdate = vi.fn(() => Promise.resolve());
  readonly requestPairingCode = vi.fn(() => Promise.resolve("ABCD1234"));
  readonly logout = vi.fn(() => Promise.resolve());
  readonly end = vi.fn();

  emit<T extends keyof BaileysEventMap>(event: T, arg: BaileysEventMap[T]): void {
    this.emitter.emit(event, arg);
  }
  close(statusCode: number): void {
    const error = Object.assign(new Error("closed"), { output: { statusCode } });
    this.emit("connection.update", {
      connection: "close",
      lastDisconnect: { error, date: new Date() },
    });
  }
}

const allow = (): Promise<SendDecision> => Promise.resolve({ allowed: true });

async function setup(
  overrides: {
    canMessage?: (t: SendTarget) => Promise<SendDecision>;
    burst?: number;
    inboundPolicy?: InboundPolicy;
    sendReadReceipts?: boolean;
    onMembership?: (e: MembershipEvent) => void;
  } = {},
) {
  const sockets: FakeSocket[] = [];
  const makeSocket = vi.fn((_init: SocketInit) => {
    const s = new FakeSocket();
    sockets.push(s);
    return s;
  });
  const states: WhatsAppConnectionState[] = [];
  const inbound: InboundEvent[] = [];
  const dropped: DropReason[] = [];
  const qrs: string[] = [];
  const adapter = new BaileysAdapter({
    shard: 0,
    authState: await createAuthState(new InMemoryKeyValueStore()),
    canMessage: overrides.canMessage ?? allow,
    pacer: new OutboundPacer({
      perMinute: 6,
      burst: overrides.burst ?? 5,
      jitterMs: [0, 0],
      now: () => Date.now(),
      random: () => 0,
    }),
    onConnectionState: (s) => states.push(s),
    makeSocket,
    random: () => 1,
    now: () => CONNECTED_AT * 1000,
    onInboundDropped: (r) => dropped.push(r),
    onQr: (qr) => qrs.push(qr),
    ...(overrides.inboundPolicy ? { inboundPolicy: overrides.inboundPolicy } : {}),
    ...(overrides.sendReadReceipts ? { sendReadReceipts: true } : {}),
    ...(overrides.onMembership ? { onMembership: overrides.onMembership } : {}),
  });
  await adapter.start(async (e) => {
    inbound.push(e);
  });
  const sock = sockets[0]!;
  sock.emit("connection.update", { connection: "open" });
  return { adapter, sockets, sock, makeSocket, states, inbound, dropped, qrs };
}

describe("BaileysAdapter.send", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("refuses identities the reply-first gate rejects and sends nothing", async () => {
    const { adapter, sock } = await setup({
      canMessage: () => Promise.resolve({ allowed: false, reason: "never_messaged" }),
    });
    const sending = adapter.send(TARGET, { text: "hello" }, "k1");
    await expect(sending).rejects.toBeInstanceOf(ReplyFirstViolation);
    await expect(sending).rejects.toMatchObject({ reason: "never_messaged" });
    expect(sock.sendMessage).not.toHaveBeenCalled();
  });

  it("renders choices and sends to the phone JID", async () => {
    const { adapter, sock } = await setup();
    const res = await adapter.send(
      TARGET,
      { text: "Keep?", choices: [{ id: "y", label: "Yes" }] },
      "k1",
    );
    expect(res).toEqual({ messageId: "OUT1" });
    expect(sock.sendMessage).toHaveBeenCalledWith(
      "6581234567@s.whatsapp.net",
      { text: "Keep?\n\n1. Yes\n\nReply with a number." },
      undefined,
    );
  });

  it("waits for the pacer before sending", async () => {
    const { adapter, sock } = await setup({ burst: 1 });
    await adapter.send(TARGET, { text: "one" }, "k1");
    const second = adapter.send(TARGET, { text: "two" }, "k2");
    await vi.advanceTimersByTimeAsync(9_999);
    expect(sock.sendMessage).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(second).resolves.toEqual({ messageId: "OUT2" });
    expect(sock.sendMessage).toHaveBeenCalledTimes(2);
  });

  it("sends once per idempotency key, even when called concurrently", async () => {
    const { adapter, sock } = await setup();
    const [a, b] = await Promise.all([
      adapter.send(TARGET, { text: "hi" }, "same"),
      adapter.send(TARGET, { text: "hi" }, "same"),
    ]);
    const c = await adapter.send(TARGET, { text: "hi" }, "same");
    expect(a).toEqual(b);
    expect(c).toEqual(a);
    expect(sock.sendMessage).toHaveBeenCalledTimes(1);
  });

  it("allows a retry with the same key after a failure", async () => {
    const { adapter, sock } = await setup();
    sock.sendMessage.mockRejectedValueOnce(new Error("socket hiccup"));
    await expect(adapter.send(TARGET, { text: "hi" }, "k")).rejects.toThrow("socket hiccup");
    await expect(adapter.send(TARGET, { text: "hi" }, "k")).resolves.toEqual({ messageId: "OUT1" });
  });
});

describe("BaileysAdapter connection lifecycle", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("reconnects with backoff after an ordinary disconnect", async () => {
    const { adapter, sock, makeSocket, states } = await setup();
    expect(adapter.isConnected()).toBe(true);
    sock.close(428);
    expect(adapter.isConnected()).toBe(false);
    expect(states.at(-1)).toEqual({ status: "reconnecting", delayMs: 1_000, code: 428 });
    await vi.advanceTimersByTimeAsync(999);
    expect(makeSocket).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(makeSocket).toHaveBeenCalledTimes(2);
  });

  it("keeps backing off when a connection opens and drops again, until it stays up a minute", async () => {
    const { sockets, states } = await setup();
    const delays: number[] = [];
    // Each new socket opens, then drops after 5 s: the delay must grow, not reset to 1 s.
    for (let i = 0; i < 4; i++) {
      const sock = sockets.at(-1)!;
      await vi.advanceTimersByTimeAsync(5_000);
      sock.close(408);
      const last = states.at(-1);
      if (last?.status === "reconnecting") delays.push(last.delayMs);
      await vi.advanceTimersByTimeAsync(last?.status === "reconnecting" ? last.delayMs : 0);
      sockets.at(-1)!.emit("connection.update", { connection: "open" });
    }
    expect(delays).toEqual([1_000, 2_000, 4_000, 8_000]);

    // Open for a full minute: the next drop starts again from the first delay.
    await vi.advanceTimersByTimeAsync(STABLE_CONNECTION_MS);
    sockets.at(-1)!.close(428);
    expect(states.at(-1)).toEqual({ status: "reconnecting", delayMs: 1_000, code: 428 });
  });

  it("stops for good when logged out (re-pairing is a runbook step)", async () => {
    const { sock, makeSocket, states } = await setup();
    sock.close(401);
    expect(states.at(-1)).toEqual({ status: "logged_out", code: 401 });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(makeSocket).toHaveBeenCalledTimes(1);
  });

  it("does not reconnect after stop()", async () => {
    const { adapter, sock, makeSocket } = await setup();
    await adapter.stop();
    expect(sock.end).toHaveBeenCalledWith(undefined);
    sock.close(428);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(makeSocket).toHaveBeenCalledTimes(1);
  });

  it("requests a pairing code with digits only once the socket asks to pair", async () => {
    const { adapter, sock, states, qrs } = await setup();
    const code = adapter.requestPairingCode("+99912345678");
    sock.emit("connection.update", { qr: "qr-data" });
    await expect(code).resolves.toBe("ABCD1234");
    expect(sock.requestPairingCode).toHaveBeenCalledWith("99912345678");
    expect(states).toContainEqual({ status: "pairing_required" });
    expect(qrs).toEqual(["qr-data"]);
  });

  it("logs out (unlinks the device) without reconnecting", async () => {
    const { adapter, sock, makeSocket, states } = await setup();
    await adapter.logout();
    expect(sock.logout).toHaveBeenCalled();
    sock.close(401);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(makeSocket).toHaveBeenCalledTimes(1);
    expect(states.at(-1)).toEqual({ status: "stopped" });
  });
});

describe("BaileysAdapter inbound", () => {
  it("normalises notify messages, ignores history appends, and sends no read receipts", async () => {
    const { sock, inbound } = await setup();
    const msg: WAMessage = {
      key: { remoteJid: "6581234567@s.whatsapp.net", id: "IN1", fromMe: false },
      messageTimestamp: CONNECTED_AT + 5,
      message: { conversation: "hi" },
    };
    sock.emit("messages.upsert", { messages: [msg], type: "append" });
    sock.emit("messages.upsert", { messages: [msg], type: "notify" });
    await vi.waitFor(() => expect(inbound).toHaveLength(1));
    expect(inbound[0]).toMatchObject({ from: "+6581234567", text: "hi", messageId: "IN1" });
    expect(sock.readMessages).not.toHaveBeenCalled();
  });

  it("quotes a message it received when replying to it, and skips unknown ids", async () => {
    const { adapter, sock, inbound } = await setup();
    const msg: WAMessage = {
      key: { remoteJid: "6581234567@s.whatsapp.net", id: "IN2", fromMe: false },
      messageTimestamp: CONNECTED_AT + 5,
      message: { conversation: "what's on friday?" },
    };
    sock.emit("messages.upsert", { messages: [msg], type: "notify" });
    await vi.waitFor(() => expect(inbound).toHaveLength(1));
    await adapter.send(TARGET, { text: "Swim at 5", replyTo: "IN2" }, "q1");
    expect(sock.sendMessage).toHaveBeenLastCalledWith(
      "6581234567@s.whatsapp.net",
      { text: "Swim at 5" },
      { quoted: msg },
    );
    await adapter.send(TARGET, { text: "ok", replyTo: "GONE" }, "q2");
    expect(sock.sendMessage).toHaveBeenLastCalledWith(
      "6581234567@s.whatsapp.net",
      { text: "ok" },
      undefined,
    );
  });
});

describe("BaileysAdapter reactions, edits and deletes", () => {
  const USER = "6581234567@s.whatsapp.net";
  const GROUP_JID = "120363000000000001@g.us";
  const text = (id: string, chat = USER, extra: Partial<WAMessage["key"]> = {}): WAMessage => ({
    key: { remoteJid: chat, id, fromMe: false, ...extra },
    messageTimestamp: CONNECTED_AT + 5,
    message: { conversation: "thanks!" },
  });

  it("reacts with the cached message's key, through the same gate as any send", async () => {
    const { adapter, sock, inbound } = await setup();
    const msg = text("IN10");
    sock.emit("messages.upsert", { messages: [msg], type: "notify" });
    await vi.waitFor(() => expect(inbound).toHaveLength(1));
    const sent = await adapter.send(
      TARGET,
      { text: "", reaction: { emoji: "👍", messageId: "IN10" } },
      "r1",
    );
    expect(sock.sendMessage).toHaveBeenLastCalledWith(USER, {
      react: { text: "👍", key: msg.key },
    });
    expect(sent.messageId).toMatch(/^OUT/);
  });

  it("rebuilds the key in a private chat when the message is no longer cached", async () => {
    const { adapter, sock } = await setup();
    await adapter.send(TARGET, { text: "", reaction: { emoji: "❤️", messageId: "OLD1" } }, "r2");
    expect(sock.sendMessage).toHaveBeenLastCalledWith(USER, {
      react: { text: "❤️", key: { remoteJid: USER, id: "OLD1", fromMe: false } },
    });
  });

  it("uses the cached key (with its author) in a group, and sends nothing when it's gone", async () => {
    const { adapter, sock, inbound } = await setup();
    const msg = text("IN11", GROUP_JID, { participant: USER });
    sock.emit("messages.upsert", { messages: [msg], type: "notify" });
    await vi.waitFor(() => expect(inbound).toHaveLength(1));
    const group: SendTarget = { ...TARGET, to: GROUP_JID, groupId: GROUP_JID };
    await adapter.send(group, { text: "", reaction: { emoji: "👍", messageId: "IN11" } }, "r3");
    expect(sock.sendMessage).toHaveBeenLastCalledWith(GROUP_JID, {
      react: { text: "👍", key: msg.key },
    });
    sock.sendMessage.mockClear();
    await expect(
      adapter.send(group, { text: "", reaction: { emoji: "👍", messageId: "GONE" } }, "r4"),
    ).rejects.toThrow(/no longer cached/);
    expect(sock.sendMessage).not.toHaveBeenCalled();
  });

  it("never reacts past the reply-first gate", async () => {
    const { adapter, sock } = await setup({
      canMessage: () => Promise.resolve({ allowed: false, reason: "never_messaged" }),
    });
    await expect(
      adapter.send(TARGET, { text: "", reaction: { emoji: "👍", messageId: "X" } }, "r5"),
    ).rejects.toBeInstanceOf(ReplyFirstViolation);
    expect(sock.sendMessage).not.toHaveBeenCalled();
  });

  it("hands over reactions and edits without caching them or sending blue ticks", async () => {
    const { adapter, sock, inbound } = await setup({ sendReadReceipts: true });
    const reaction: WAMessage = {
      key: { remoteJid: USER, id: "REACT1", fromMe: false },
      messageTimestamp: CONNECTED_AT + 5,
      message: { reactionMessage: { text: "👍", key: { id: "OUT1", fromMe: true } } },
    };
    const edit: WAMessage = {
      key: { remoteJid: USER, id: "EDIT1", fromMe: false },
      messageTimestamp: CONNECTED_AT + 6,
      message: {
        protocolMessage: { type: 14, key: { id: "IN9" }, editedMessage: { conversation: "8pm" } },
      },
    };
    sock.emit("messages.upsert", { messages: [reaction, edit], type: "notify" });
    await vi.waitFor(() => expect(inbound).toHaveLength(2));
    expect(inbound[0]).toMatchObject({ reaction: { emoji: "👍" }, replyToMessageId: "OUT1" });
    expect(inbound[1]).toMatchObject({ text: "8pm", revision: { kind: "edit", target: "IN9" } });
    expect(sock.readMessages).not.toHaveBeenCalled();
    // Not cached: a reply can't quote a reaction.
    await adapter.send(TARGET, { text: "ok", replyTo: "REACT1" }, "q9");
    expect(sock.sendMessage).toHaveBeenLastCalledWith(USER, { text: "ok" }, undefined);
  });

  it("still passes on deletes from the offline backlog, and nothing else from it", async () => {
    const { sock, inbound } = await setup();
    const revoke = (id: string, ts: number): WAMessage => ({
      key: { remoteJid: USER, id, fromMe: false },
      messageTimestamp: ts,
      message: { protocolMessage: { type: 0, key: { id: "IN1" } } },
    });
    sock.emit("messages.upsert", {
      messages: [revoke("DEL1", CONNECTED_AT - 600), text("OLD", USER)],
      type: "append",
    });
    sock.emit("messages.upsert", {
      messages: [revoke("DEL2", CONNECTED_AT - 600)],
      type: "notify",
    });
    await vi.waitFor(() => expect(inbound).toHaveLength(2));
    expect(inbound.map((e) => e.revision)).toEqual([
      { kind: "delete", target: "IN1" },
      { kind: "delete", target: "IN1" },
    ]);
  });
});

const ALLOWED = "6581234567@s.whatsapp.net";
const OTHER = "6591234567@s.whatsapp.net";
const GROUP = "120363000000000001@g.us";
const OTHER_GROUP = "120363000000000009@g.us";
const ALLOWLIST: InboundPolicy = {
  allowedSenders: new Set(["+6581234567"]),
  allowedGroups: new Set([GROUP]),
};

let seq = 0;
const live = (
  chat: string,
  extra: Partial<WAMessage["key"]> = {},
  messageTimestamp = CONNECTED_AT + 1,
): WAMessage => ({
  key: { remoteJid: chat, id: `IN${++seq}`, fromMe: false, ...extra },
  messageTimestamp,
  message: { imageMessage: { mimetype: "image/jpeg", caption: "hello" } },
});

describe("BaileysAdapter inbound filtering (personal-number safety)", () => {
  it("drops non-allowlisted senders before caching, handing over or acknowledging", async () => {
    const { adapter, sock, inbound, dropped } = await setup({
      inboundPolicy: ALLOWLIST,
      sendReadReceipts: true,
    });
    const msg = live(OTHER);
    sock.emit("messages.upsert", { messages: [msg], type: "notify" });
    await vi.waitFor(() => expect(dropped).toEqual(["sender_not_allowed"]));
    expect(inbound).toEqual([]);
    expect(sock.readMessages).not.toHaveBeenCalled();
    await expect(adapter.downloadMedia(`wa-media:${msg.key.id}`)).rejects.toThrow(RangeError);
  });

  it("lets allowlisted senders through", async () => {
    const { sock, inbound, dropped } = await setup({ inboundPolicy: ALLOWLIST });
    sock.emit("messages.upsert", { messages: [live(ALLOWED)], type: "notify" });
    await vi.waitFor(() => expect(inbound).toHaveLength(1));
    expect(inbound[0]).toMatchObject({ from: "+6581234567" });
    expect(dropped).toEqual([]);
  });

  it("drops groups that are not allowlisted, and unlisted senders in allowed groups", async () => {
    const { sock, inbound, dropped } = await setup({ inboundPolicy: ALLOWLIST });
    sock.emit("messages.upsert", {
      messages: [
        live(OTHER_GROUP, { participant: ALLOWED }),
        live(GROUP, { participant: OTHER }),
        live(GROUP, { participant: ALLOWED }),
      ],
      type: "notify",
    });
    await vi.waitFor(() => expect(inbound).toHaveLength(1));
    expect(inbound[0]).toMatchObject({ groupId: GROUP, from: "+6581234567" });
    expect(dropped).toEqual(["group_not_allowed", "sender_not_allowed"]);
  });

  it("always ignores own messages, history appends and anything older than the connection", async () => {
    const { sock, inbound, dropped } = await setup();
    sock.emit("messages.upsert", { messages: [live(ALLOWED)], type: "append" });
    sock.emit("messages.upsert", {
      messages: [live(ALLOWED, { fromMe: true }), live(ALLOWED, {}, CONNECTED_AT - 1)],
      type: "notify",
    });
    await vi.waitFor(() => expect(dropped).toEqual(["from_me", "stale"]));
    expect(inbound).toEqual([]);
  });
});

describe("BaileysAdapter groups and typing", () => {
  it("reports someone added to a group, with the group's name and members", async () => {
    const events: MembershipEvent[] = [];
    const { sock } = await setup({ onMembership: (e) => events.push(e) });
    sock.emit("group-participants.update", {
      id: "120363000000000001@g.us",
      author: "222@lid",
      authorPn: "6581234567@s.whatsapp.net",
      participants: [{ id: "6581234568@s.whatsapp.net" }],
      action: "add",
    });
    await vi.waitFor(() => expect(events).toHaveLength(1));
    expect(events[0]).toMatchObject({
      groupId: "120363000000000001@g.us",
      groupName: "Tan family",
      action: "added",
      actor: "+6581234567",
      members: ["+6581234567", "+6581234568"],
    });
  });

  it("ignores groups outside the allowlist", async () => {
    const events: MembershipEvent[] = [];
    const { sock } = await setup({
      onMembership: (e) => events.push(e),
      inboundPolicy: { allowedSenders: new Set(["+6581234567"]), allowedGroups: new Set() },
    });
    sock.emit("group-participants.update", {
      id: "120363000000000001@g.us",
      author: "6581234567@s.whatsapp.net",
      participants: [{ id: "6581234568@s.whatsapp.net" }],
      action: "add",
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(events).toEqual([]);
    expect(sock.groupMetadata).not.toHaveBeenCalled();
  });

  it("leaves a group and shows typing in a chat", async () => {
    const { adapter, sock } = await setup();
    await adapter.leaveGroup("120363000000000001@g.us");
    expect(sock.groupLeave).toHaveBeenCalledWith("120363000000000001@g.us");
    await adapter.typing(TARGET);
    expect(sock.sendPresenceUpdate).toHaveBeenCalledWith("composing", "6581234567@s.whatsapp.net");
    await adapter.typing({ ...TARGET, groupId: GROUP }, "paused");
    expect(sock.sendPresenceUpdate).toHaveBeenLastCalledWith("paused", GROUP);
  });

  it("sends no read receipt or typing where Rift may not message, checking once per chat", async () => {
    let allowed = false;
    const canMessage = vi.fn(() =>
      Promise.resolve<SendDecision>(
        allowed ? { allowed: true } : { allowed: false, reason: "never_messaged" },
      ),
    );
    const { adapter, sock } = await setup({ canMessage, sendReadReceipts: true });
    await adapter.typing(TARGET);
    await adapter.markRead(TARGET, ["X1"]);
    expect(sock.sendPresenceUpdate).not.toHaveBeenCalled();
    expect(sock.readMessages).not.toHaveBeenCalled();

    allowed = true;
    canMessage.mockClear();
    await adapter.markRead(TARGET, ["X1"]);
    for (let i = 0; i < 5; i++) await adapter.typing(TARGET);
    expect(sock.readMessages).toHaveBeenCalledTimes(1);
    expect(sock.sendPresenceUpdate).toHaveBeenCalledTimes(5);
    expect(canMessage).toHaveBeenCalledTimes(1); // remembered for the chat, not asked per refresh
  });

  it("marks read only when asked and only with sendReadReceipts, using the cached keys", async () => {
    const off = await setup();
    const quiet = live(ALLOWED);
    off.sock.emit("messages.upsert", { messages: [quiet], type: "notify" });
    await vi.waitFor(() => expect(off.inbound).toHaveLength(1));
    await off.adapter.markRead(TARGET, [quiet.key.id ?? ""]);
    expect(off.sock.readMessages).not.toHaveBeenCalled();

    const { adapter, sock, inbound } = await setup({ sendReadReceipts: true });
    const dm = live(ALLOWED);
    const inGroup = live(GROUP, { participant: ALLOWED });
    sock.emit("messages.upsert", { messages: [dm, inGroup], type: "notify" });
    await vi.waitFor(() => expect(inbound).toHaveLength(2));
    expect(sock.readMessages).not.toHaveBeenCalled(); // never on arrival
    await adapter.markRead(TARGET, [dm.key.id ?? "", "GONE"]);
    expect(sock.readMessages).toHaveBeenLastCalledWith([
      dm.key,
      { remoteJid: ALLOWED, id: "GONE", fromMe: false },
    ]);
    await adapter.markRead({ ...TARGET, groupId: GROUP }, [inGroup.key.id ?? "", "GONE2"]);
    expect(sock.readMessages).toHaveBeenLastCalledWith([inGroup.key]);
  });
});
