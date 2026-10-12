import {
  SIM_CLOSE,
  SIM_PROTOCOL_VERSION,
  type SimBotEvent,
} from "@rift/channels/simulator-protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SimServer } from "../src/server/server.js";
import { JsonClient, personId, personTab, say, startSim, TOKEN } from "./helpers.js";

type Ev<T extends SimBotEvent["type"]> = Extract<SimBotEvent, { type: T }>;
const is =
  <T extends SimBotEvent["type"]>(type: T) =>
  (f: SimBotEvent): f is Ev<T> =>
    f.type === type;

let sim: SimServer;
const open: JsonClient[] = [];

async function bot(token = TOKEN, protocol = SIM_PROTOCOL_VERSION) {
  const c = await JsonClient.open<SimBotEvent>(`ws://localhost:${sim.port}/bot`);
  open.push(c);
  c.send({ type: "hello", protocol, token });
  return c;
}

async function tab(name: string) {
  const t = await personTab(sim, personId(sim, name));
  open.push(t);
  return t;
}

const familyId = () => sim.state.listChats().find((c) => c.name === "Family")!.id;

beforeEach(async () => {
  sim = await startSim();
});
afterEach(async () => {
  for (const c of open.splice(0)) c.close();
  await sim.close();
});

describe("bot login", () => {
  it("welcomes the bot as Rift with the chats Rift is in", async () => {
    const b = await bot();
    const welcome = await b.next(is("welcome"));
    expect(welcome.self).toMatchObject({ phone: "+99900000000", name: "Rift" });
    expect(welcome.chats).toEqual([
      expect.objectContaining({
        kind: "group",
        name: "Family",
        members: ["+99910000001", "+99910000002", "+99900000000"],
      }),
    ]);
  });

  it("rejects a bad token and a wrong protocol version", async () => {
    expect(await (await bot("nope")).waitClosed()).toBe(SIM_CLOSE.unauthorized);
    expect(await (await bot(TOKEN, 99)).waitClosed()).toBe(SIM_CLOSE.badVersion);
  });

  it("a second bot replaces the first", async () => {
    const first = await bot();
    await first.next(is("welcome"));
    const second = await bot();
    await second.next(is("welcome"));
    expect(await first.waitClosed()).toBe(SIM_CLOSE.replaced);
  });
});

describe("inbound", () => {
  it("delivers every group message, with mentions as numbers and quotes", async () => {
    const b = await bot();
    await b.next(is("welcome"));
    const priya = await tab("Priya");
    say(priya, { type: "send", chatId: familyId(), text: "who's driving?" });
    const plain = (await b.next(is("message"))).message;
    expect(plain).toMatchObject({ chatKind: "group", chatName: "Family", mentions: [] });
    expect(plain.from.phone).toBe("+99910000001");

    say(priya, { type: "send", chatId: familyId(), text: "@Rift add swim", quotedId: plain.id });
    const mention = (await b.next(is("message"))).message;
    expect(mention.text).toBe("@99900000000 add swim");
    expect(mention.mentions).toEqual(["+99900000000"]);
    expect(mention.quoted).toEqual({ id: plain.id, senderPhone: "+99910000001" });
  });

  it("queues messages while the bot is offline and flags them on login", async () => {
    const priya = await tab("Priya");
    say(priya, { type: "send", chatId: familyId(), text: "while you were out" });
    await priya.next((f) => f.type === "message");
    const b = await bot();
    await b.next(is("welcome"));
    const queued = (await b.next(is("message"))).message;
    expect(queued).toMatchObject({ text: "while you were out", offline: true });
  });

  it("reports membership changes and media", async () => {
    const b = await bot();
    await b.next(is("welcome"));
    const priya = await tab("Priya");
    say(priya, {
      type: "group.add",
      chatId: familyId(),
      personIds: [personId(sim, "Ravi (driver)")],
    });
    const added = (await b.next(is("membership"))).event;
    expect(added).toMatchObject({
      action: "added",
      actor: "+99910000001",
      participants: ["+99910000003"],
    });

    const res = await fetch(`${sim.url}/api/media?voice=1`, {
      method: "POST",
      headers: { "content-type": "audio/webm" },
      body: new Uint8Array([1, 2, 3, 4]),
    });
    const { media } = (await res.json()) as { media: { id: string } };
    say(priya, { type: "send", chatId: familyId(), text: "", mediaIds: [media.id] });
    const voice = (await b.next(is("message"))).message;
    expect(voice.media[0]).toMatchObject({ kind: "audio", voice: true, size: 4 });
    b.send({ type: "media.get", requestId: "m1", mediaId: media.id });
    const got = await b.next(is("media"));
    expect(Buffer.from(got.dataBase64, "base64")).toEqual(Buffer.from([1, 2, 3, 4]));
  });
});

describe("outbound", () => {
  it("acks sends with the message id, then delivered and read receipts", async () => {
    const b = await bot();
    await b.next(is("welcome"));
    b.send({ type: "send", requestId: "s1", chatId: familyId(), text: "Noted." });
    const ack = await b.next(is("ack"));
    expect(ack).toMatchObject({ requestId: "s1", chatId: familyId() });
    const arjun = await tab("Arjun");
    expect(await b.next(is("receipt"))).toMatchObject({
      messageId: ack.messageId,
      by: "+99910000002",
      status: "delivered",
    });
    say(arjun, { type: "read", chatId: familyId() });
    expect(await b.next(is("receipt"))).toMatchObject({ status: "read" });
  });

  it("reports delivered at once when the recipient is online", async () => {
    const b = await bot();
    await b.next(is("welcome"));
    await tab("Arjun");
    await new Promise((r) => setTimeout(r, 50)); // let the tab's "act" land
    b.send({ type: "send", requestId: "s3", chatId: familyId(), text: "Noted." });
    const ack = await b.next(is("ack"));
    expect(await b.next(is("receipt"))).toMatchObject({
      messageId: ack.messageId,
      by: "+99910000002",
      status: "delivered",
    });
  });

  it("errors on an unknown number and shows typing and presence to the UI", async () => {
    const b = await bot();
    await b.next(is("welcome"));
    b.send({ type: "send", requestId: "s2", to: "+99955555555", text: "hi" });
    expect(await b.next(is("error"))).toMatchObject({ requestId: "s2" });
    const priya = await tab("Priya");
    b.send({ type: "typing", chatId: familyId(), state: "composing" });
    expect(await priya.next((f) => f.type === "typing")).toMatchObject({
      personId: sim.state.riftId,
    });
    b.send({ type: "presence", state: "available" });
    await priya.next(
      (f) => f.type === "presence" && "personId" in f && f.personId === sim.state.riftId,
    );
    expect(sim.state.presenceOf(sim.state.riftId).online).toBe(true);
  });
});

describe("reactions, edits and deletes", () => {
  it("tells the bot about reactions, edits and deletes by others", async () => {
    const b = await bot();
    await b.next(is("welcome"));
    b.send({ type: "send", requestId: "s1", chatId: familyId(), text: "Shall I book it?" });
    const riftMsg = (await b.next(is("ack"))).messageId;
    const priya = await tab("Priya");
    say(priya, { type: "react", messageId: riftMsg ?? "", emoji: "👍" });
    const r = (await b.next(is("reaction"))).reaction;
    expect(r).toMatchObject({
      chatId: familyId(),
      chatKind: "group",
      messageId: riftMsg,
      messageSenderPhone: "+99900000000",
      emoji: "👍",
    });
    expect(r.from.phone).toBe("+99910000001");
    say(priya, { type: "react", messageId: riftMsg ?? "", emoji: "" });
    expect((await b.next(is("reaction"))).reaction).toMatchObject({ emoji: "" });

    say(priya, { type: "send", chatId: familyId(), text: "dinner at 7" });
    const original = (await b.next(is("message"))).message;
    say(priya, { type: "edit", messageId: original.id, text: "@Rift dinner at 8" });
    const edited = await b.next(is("edited"));
    expect(edited.editId).not.toBe(original.id);
    expect(edited.message).toMatchObject({
      id: original.id,
      text: "@99900000000 dinner at 8",
      mentions: ["+99900000000"],
    });

    say(priya, { type: "delete", messageId: original.id });
    expect((await b.next(is("deleted"))).deletion).toMatchObject({
      chatId: familyId(),
      messageId: original.id,
    });
  });

  it("lets the bot react as Rift and acks with the reaction's own id", async () => {
    const b = await bot();
    await b.next(is("welcome"));
    const priya = await tab("Priya");
    say(priya, { type: "send", chatId: familyId(), text: "thanks Rift!" });
    const m = (await b.next(is("message"))).message;
    b.send({ type: "react", requestId: "r1", chatId: familyId(), messageId: m.id, emoji: "❤️" });
    const ack = await b.next(is("ack"));
    expect(ack.messageId).toBeTruthy();
    expect(ack.messageId).not.toBe(m.id);
    expect(sim.state.message(m.id)?.reactions).toEqual({ [sim.state.riftId]: "❤️" });
    // Its own reaction is not echoed back.
    b.send({ type: "react", requestId: "r2", chatId: familyId(), messageId: "nope", emoji: "👍" });
    expect(await b.next(is("error"))).toMatchObject({ requestId: "r2" });
    expect(b.frames.some((f) => f.type === "reaction")).toBe(false);
  });
});
