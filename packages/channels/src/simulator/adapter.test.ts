import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type WebSocket, WebSocketServer } from "ws";
import { ReplyFirstViolation } from "../errors.js";
import { OutboundPacer } from "../rate-limit.js";
import type { SendDecision } from "../reply-first.js";
import type { InboundEvent, SendTarget } from "../types.js";
import { SimulatorAdapter, type SimulatorConnectionState } from "./adapter.js";
import {
  normalizeSimDelete,
  normalizeSimEdit,
  normalizeSimMessage,
  normalizeSimReaction,
} from "./normalize.js";
import {
  SIM_CLOSE,
  SIM_PROTOCOL_VERSION,
  type SimBotCommand,
  type SimBotEvent,
  type SimBotMessage,
  type SimBotReaction,
} from "./protocol.js";

// Fictional +999 numbers only (AGENTS.md).
const RIFT = { id: "p-rift", phone: "+99900000000", name: "Otie" };
const PRIYA = { id: "p-priya", phone: "+99910000001", name: "Priya" };
const RAVI = "+99910000003";

const msg = (over: Partial<SimBotMessage> = {}): SimBotMessage => ({
  id: "3EB0AAA",
  chatId: "d-1",
  chatKind: "direct",
  from: PRIYA,
  text: "hello",
  mentions: [],
  forwarded: false,
  media: [],
  timestamp: 1_760_000_000_000,
  ...over,
});

describe("normalizeSimMessage", () => {
  const ctx = { shard: 0, self: RIFT };

  it("keeps +999 senders as E.164 and addresses direct messages to Otie", () => {
    expect(normalizeSimMessage(msg(), ctx)).toEqual({
      channel: "whatsapp",
      shard: 0,
      messageId: "3EB0AAA",
      from: "+99910000001",
      fromKind: "phone",
      addressedToRift: true,
      text: "hello",
      media: [],
      forwarded: false,
      receivedAt: new Date(1_760_000_000_000),
    });
  });

  it("in groups, is addressed only by a mention or a quote of Otie", () => {
    const g = { chatId: "g-1", chatKind: "group" as const };
    expect(normalizeSimMessage(msg(g), ctx)).toMatchObject({
      groupId: "g-1",
      addressedToRift: false,
    });
    expect(normalizeSimMessage(msg({ ...g, mentions: [RIFT.phone] }), ctx)?.addressedToRift).toBe(
      true,
    );
    const quoted = normalizeSimMessage(
      msg({ ...g, quoted: { id: "Q1", senderPhone: RIFT.phone } }),
      ctx,
    );
    expect(quoted).toMatchObject({ addressedToRift: true, replyToMessageId: "Q1" });
    const otherQuote = msg({ ...g, quoted: { id: "Q2", senderPhone: PRIYA.phone } });
    expect(normalizeSimMessage(otherQuote, ctx)?.addressedToRift).toBe(false);
  });

  it("maps media to handles, captions and voice notes; ignores own and empty messages", () => {
    const e = normalizeSimMessage(
      msg({
        text: "receipt",
        forwarded: true,
        media: [
          { id: "m-1", kind: "image", mimeType: "image/jpeg", size: 3 },
          { id: "m-2", kind: "audio", mimeType: "audio/webm", size: 9, voice: true },
        ],
      }),
      ctx,
    );
    expect(e?.forwarded).toBe(true);
    expect(e?.media).toEqual([
      {
        kind: "image",
        mimeType: "image/jpeg",
        handle: "sim-media:m-1",
        caption: "receipt",
        bytes: 3,
      },
      { kind: "audio", mimeType: "audio/webm", handle: "sim-media:m-2", voice: true, bytes: 9 },
    ]);
    expect(normalizeSimMessage(msg({ from: RIFT }), ctx)).toBeNull();
    expect(normalizeSimMessage(msg({ text: "" }), ctx)).toBeNull();
    expect(normalizeSimMessage(msg({ from: { ...PRIYA, phone: "priya" } }), ctx)).toBeNull();
  });
});

const reaction = (over: Partial<SimBotReaction> = {}): SimBotReaction => ({
  id: "R-1",
  chatId: "d-1",
  chatKind: "direct",
  from: PRIYA,
  messageId: "3EB0RIFT",
  messageSenderPhone: RIFT.phone,
  emoji: "👍",
  timestamp: 1_760_000_000_000,
  ...over,
});

describe("normalizeSim reactions, edits and deletes", () => {
  const ctx = { shard: 0, self: RIFT };

  it("turns a reaction to Otie's message into an addressed [reacted …] on that message", () => {
    expect(normalizeSimReaction(reaction(), ctx)).toMatchObject({
      messageId: "R-1",
      addressedToRift: true,
      text: "[reacted 👍]",
      replyToMessageId: "3EB0RIFT",
      reaction: { emoji: "👍" },
    });
    const own = reaction({ messageSenderPhone: PRIYA.phone });
    expect(normalizeSimReaction(own, ctx)?.addressedToRift).toBe(false);
  });

  it("drops removals, group reactions, Otie's own and non-emoji reactions", () => {
    expect(normalizeSimReaction(reaction({ emoji: "" }), ctx)).toBeNull();
    expect(normalizeSimReaction(reaction({ chatKind: "group", chatId: "g-1" }), ctx)).toBeNull();
    expect(normalizeSimReaction(reaction({ from: RIFT }), ctx)).toBeNull();
    expect(normalizeSimReaction(reaction({ emoji: "ok" }), ctx)).toBeNull();
  });

  it("reads an edit as a revision with the new text; group edits address Otie only by mention", () => {
    expect(normalizeSimEdit("E-1", msg({ text: "8pm" }), ctx)).toMatchObject({
      messageId: "E-1",
      text: "8pm",
      addressedToRift: true,
      revision: { kind: "edit", target: "3EB0AAA" },
    });
    const g = { chatId: "g-1", chatKind: "group" as const, text: "8pm" };
    expect(normalizeSimEdit("E-2", msg(g), ctx)).toMatchObject({
      groupId: "g-1",
      addressedToRift: false,
    });
    expect(
      normalizeSimEdit("E-3", msg({ ...g, mentions: [RIFT.phone] }), ctx)?.addressedToRift,
    ).toBe(true);
  });

  it("reads a delete for everyone", () => {
    const d = { id: "D-1", chatId: "d-1", chatKind: "direct" as const, from: PRIYA };
    expect(normalizeSimDelete({ ...d, messageId: "3EB0AAA", timestamp: 1 }, ctx)).toMatchObject({
      messageId: "D-1",
      text: "",
      revision: { kind: "delete", target: "3EB0AAA" },
    });
  });
});

const replyTo = (ws: WebSocket, e: SimBotEvent) => ws.send(JSON.stringify(e));

/** A fake `/bot` endpoint that logs commands and answers sends and media requests. */
async function fakeServer(opts: { closeWith?: number } = {}) {
  const wss = new WebSocketServer({ port: 0 });
  await new Promise<void>((r) => wss.once("listening", () => r()));
  const commands: SimBotCommand[] = [];
  const sockets: WebSocket[] = [];
  let n = 0;
  wss.on("connection", (ws) => {
    sockets.push(ws);
    ws.on("message", (raw) => {
      const cmd = JSON.parse(String(raw)) as SimBotCommand;
      commands.push(cmd);
      if (cmd.type === "hello") {
        if (opts.closeWith) return ws.close(opts.closeWith);
        return replyTo(ws, {
          type: "welcome",
          protocol: SIM_PROTOCOL_VERSION,
          self: RIFT,
          chats: [],
        });
      }
      if (cmd.type === "send" || cmd.type === "react")
        replyTo(ws, { type: "ack", requestId: cmd.requestId, messageId: `OUT${++n}` });
      if (cmd.type === "media.get") {
        replyTo(ws, {
          type: "media",
          requestId: cmd.requestId,
          mimeType: "image/jpeg",
          dataBase64: "AQID",
        });
      }
    });
  });
  const port = (wss.address() as AddressInfo).port;
  return {
    url: `ws://127.0.0.1:${port}/bot`,
    commands,
    sends: () => commands.filter((c) => c.type === "send"),
    push: (e: SimBotEvent) => {
      for (const s of sockets) s.send(JSON.stringify(e));
    },
    dropAll: () => {
      for (const s of sockets) s.terminate();
    },
    close: () => new Promise<void>((r) => wss.close(() => r())),
  };
}

const TO_PRIYA: SendTarget = { channel: "whatsapp", shard: 0, to: PRIYA.phone };
const allow = (): Promise<SendDecision> => Promise.resolve({ allowed: true });
let cleanup: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const c of cleanup.toReversed()) await c();
  cleanup = [];
});

async function setup(
  over: {
    canMessage?: (t: SendTarget) => Promise<SendDecision>;
    burst?: number;
    closeWith?: number;
    sendReadReceipts?: boolean;
  } = {},
) {
  const server = await fakeServer(over.closeWith ? { closeWith: over.closeWith } : {});
  const states: SimulatorConnectionState[] = [];
  const inbound: InboundEvent[] = [];
  const pacer = new OutboundPacer({ perMinute: 600, burst: over.burst ?? 5, jitterMs: [0, 0] });
  const reserve = vi.spyOn(pacer, "reserve");
  const adapter = new SimulatorAdapter({
    url: server.url,
    token: "t",
    shard: 0,
    canMessage: over.canMessage ?? allow,
    pacer,
    onConnectionState: (s) => states.push(s),
    backoff: { initialMs: 10, maxMs: 10, factor: 1 },
    ...(over.sendReadReceipts ? { sendReadReceipts: true } : {}),
  });
  await adapter.start(async (e) => {
    inbound.push(e);
  });
  cleanup.push(
    () => server.close(),
    () => adapter.stop(),
  );
  return { server, adapter, states, inbound, reserve };
}

describe("SimulatorAdapter", () => {
  it("logs in with the token and protocol version, then delivers inbound events", async () => {
    const { server, adapter, inbound, states } = await setup();
    await adapter.ready();
    expect(server.commands[0]).toEqual({
      type: "hello",
      protocol: SIM_PROTOCOL_VERSION,
      token: "t",
    });
    expect(states.map((s) => s.status)).toEqual(["connecting", "open"]);
    server.push({ type: "message", message: msg() });
    await vi.waitFor(() => expect(inbound).toHaveLength(1));
    expect(inbound[0]?.from).toBe(PRIYA.phone);
  });

  it("reply-first: blocks messaging a fake person who never wrote, and sends nothing", async () => {
    const canMessage = (t: SendTarget): Promise<SendDecision> =>
      Promise.resolve(
        t.to === RAVI ? { allowed: false, reason: "never_messaged" } : { allowed: true },
      );
    const { server, adapter, reserve } = await setup({ canMessage });
    await adapter.ready();
    const blocked = adapter.send({ ...TO_PRIYA, to: RAVI }, { text: "hi" }, "k1");
    await expect(blocked).rejects.toBeInstanceOf(ReplyFirstViolation);
    expect(server.sends()).toEqual([]);
    expect(reserve).not.toHaveBeenCalled();
  });

  it("paces, renders choices and dedupes by idempotency key", async () => {
    const { server, adapter, reserve } = await setup();
    await adapter.ready();
    const message = { text: "Keep which?", choices: [{ id: "a", label: "Swim" }] };
    const [a, b] = await Promise.all([
      adapter.send(TO_PRIYA, message, "same"),
      adapter.send(TO_PRIYA, message, "same"),
    ]);
    expect(a).toEqual({ messageId: "OUT1" });
    expect(b).toBe(a);
    expect(reserve).toHaveBeenCalledTimes(1);
    expect(server.sends()).toEqual([
      expect.objectContaining({
        to: PRIYA.phone,
        text: "Keep which?\n\n1. Swim\n\nReply with a number.",
      }),
    ]);
    await adapter.send({ ...TO_PRIYA, groupId: "g-1" }, { text: "ok" }, "other");
    expect(server.sends()[1]).toMatchObject({ chatId: "g-1" });
  });

  it("waits for the pacer when the burst is spent", async () => {
    const { adapter } = await setup({ burst: 1 });
    await adapter.ready();
    // Timed from before the first send: on a loaded box the first send alone can take the pacer's
    // whole 100 ms, so the second, timed on its own, rightly doesn't wait.
    const t0 = Date.now();
    await adapter.send(TO_PRIYA, { text: "1" }, "p1");
    await adapter.send(TO_PRIYA, { text: "2" }, "p2");
    expect(Date.now() - t0).toBeGreaterThanOrEqual(80); // 600/min = one per 100 ms
  });

  it("marks read only when asked (and only with sendReadReceipts), and pauses typing", async () => {
    const off = await setup();
    await off.adapter.ready();
    off.server.push({ type: "message", message: msg() });
    await vi.waitFor(() => expect(off.inbound).toHaveLength(1));
    await off.adapter.markRead(TO_PRIYA, ["3EB0AAA"]);

    const { server, adapter, inbound } = await setup({ sendReadReceipts: true });
    await adapter.ready();
    server.push({ type: "message", message: msg() });
    await vi.waitFor(() => expect(inbound).toHaveLength(1));
    await adapter.typing(TO_PRIYA);
    await adapter.markRead(TO_PRIYA, ["3EB0AAA"]);
    await adapter.typing(TO_PRIYA, "paused");
    await vi.waitFor(() =>
      expect(server.commands.filter((c) => c.type === "typing" || c.type === "read")).toEqual([
        { type: "typing", chatId: "d-1", state: "composing" },
        { type: "read", chatId: "d-1", messageIds: ["3EB0AAA"] },
        { type: "typing", chatId: "d-1", state: "paused" },
      ]),
    );
    expect(off.server.commands.filter((c) => c.type === "read")).toEqual([]);
  });

  it("downloads media by handle and rejects unknown handles", async () => {
    const { server, adapter, inbound } = await setup();
    await adapter.ready();
    const media = [{ id: "m-9", kind: "image" as const, mimeType: "image/jpeg", size: 3 }];
    server.push({ type: "message", message: msg({ media }) });
    await vi.waitFor(() => expect(inbound).toHaveLength(1));
    expect(await adapter.downloadMedia("sim-media:m-9")).toEqual(Buffer.from([1, 2, 3]));
    await expect(adapter.downloadMedia("sim-media:nope")).rejects.toBeInstanceOf(RangeError);
  });

  it("reconnects after a drop and stops for good when unauthorized", async () => {
    const { server, adapter, states } = await setup();
    await adapter.ready();
    server.dropAll();
    await vi.waitFor(() => expect(states.filter((s) => s.status === "open")).toHaveLength(2));
    expect(states.map((s) => s.status)).toContain("reconnecting");

    const bad = await setup({ closeWith: SIM_CLOSE.unauthorized });
    await expect(bad.adapter.ready()).rejects.toThrow(/unauthorized/);
    expect(bad.states.at(-1)).toEqual({ status: "unauthorized", code: SIM_CLOSE.unauthorized });
  });

  it("reacts through the reply-first gate and the pacer, with a react command", async () => {
    const { server, adapter, reserve } = await setup();
    await adapter.ready();
    const sent = await adapter.send(
      TO_PRIYA,
      { text: "", reaction: { emoji: "👍", messageId: "3EB0AAA" } },
      "react-1",
    );
    expect(sent).toEqual({ messageId: "OUT1" });
    expect(reserve).toHaveBeenCalledTimes(1);
    expect(server.commands.at(-1)).toMatchObject({
      type: "react",
      to: PRIYA.phone,
      messageId: "3EB0AAA",
      emoji: "👍",
    });
    expect(server.sends()).toEqual([]);
    const blocked = await setup({
      canMessage: () => Promise.resolve({ allowed: false, reason: "never_messaged" }),
    });
    await blocked.adapter.ready();
    await expect(
      blocked.adapter.send(TO_PRIYA, { text: "", reaction: { emoji: "👍", messageId: "X" } }, "r"),
    ).rejects.toBeInstanceOf(ReplyFirstViolation);
    expect(blocked.server.commands.filter((c) => c.type === "react")).toEqual([]);
  });

  it("delivers reactions, edits and deletes in order with messages", async () => {
    const { server, adapter, inbound } = await setup();
    await adapter.ready();
    server.push({ type: "message", message: msg() });
    server.push({ type: "reaction", reaction: reaction() });
    server.push({ type: "edited", editId: "E-1", message: msg({ text: "hello there" }) });
    server.push({
      type: "deleted",
      deletion: {
        id: "D-1",
        chatId: "d-1",
        chatKind: "direct",
        from: PRIYA,
        messageId: "3EB0AAA",
        timestamp: 1,
      },
    });
    await vi.waitFor(() => expect(inbound).toHaveLength(4));
    expect(inbound.map((e) => e.reaction?.emoji ?? e.revision?.kind ?? "message")).toEqual([
      "message",
      "👍",
      "edit",
      "delete",
    ]);
  });
});
