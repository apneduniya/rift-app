import type { InboundEvent } from "@rift/channels";
import { describe, expect, it } from "vitest";
import { BoxWaker, mayNeedBox, wakeNeed } from "./wake.js";

const msg = (over: Partial<InboundEvent> = {}): InboundEvent => ({
  channel: "whatsapp",
  shard: 0,
  messageId: "m1",
  from: "+99955550001",
  addressedToRift: true,
  text: "what's on tomorrow?",
  media: [],
  forwarded: false,
  receivedAt: new Date(0),
  ...over,
});
const voice = { kind: "audio" as const, mimeType: "audio/ogg", handle: "h", voice: true };

describe("mayNeedBox (the cheap checks before any database work)", () => {
  const cases: Array<[string, Partial<InboundEvent>, boolean]> = [
    ["a message to Otie", {}, true],
    ["a voice note", { text: "", media: [voice] }, true],
    ["a group message not addressed to Otie", { groupId: "g1", addressedToRift: false }, false],
    ["a reaction", { reaction: { emoji: "👍" } }, false],
    ["an edit", { revision: { kind: "edit", target: "m0" } }, false],
    ["a delete", { revision: { kind: "delete", target: "m0" } }, false],
    ['the "page" shortcut', { text: "Page!" }, false],
    ['the "stop summaries" shortcut', { text: "stop summaries" }, false],
    ["STOP (OT-002)", { text: "STOP" }, false],
    [
      "START (OT-002): never a pre-wake (an opted-out START gets the fixed answer)",
      { text: "start" },
      false,
    ],
    ['a forwarded "stop" is a turn, not an opt-out', { text: "stop", forwarded: true }, true],
  ];
  for (const [name, over, want] of cases) it(name, () => expect(mayNeedBox(msg(over))).toBe(want));

  it("sizes the wake for a voice note", () => {
    expect(wakeNeed(msg({ media: [voice] }))).toEqual({ work: "transcription" });
    expect(wakeNeed(msg())).toEqual({ work: "chat" });
  });
});

describe("BoxWaker", () => {
  it("wakes once per sender per burst, and again after the debounce", () => {
    let now = 0;
    const calls: string[] = [];
    const waker = new BoxWaker({
      wake: async (t) => void calls.push(t.from),
      debounceMs: 30_000,
      now: () => now,
    });
    waker.onMessage(msg());
    waker.onMessage(msg({ messageId: "m2" }));
    waker.onMessage(msg({ from: "+99955550002" }));
    now = 31_000;
    waker.onMessage(msg({ messageId: "m3" }));
    expect(calls).toEqual(["+99955550001", "+99955550002", "+99955550001"]);
  });

  it("never wakes for messages that won't reach a box", () => {
    const calls: string[] = [];
    const waker = new BoxWaker({ wake: async (t) => void calls.push(t.from) });
    waker.onMessage(msg({ reaction: { emoji: "👍" } }));
    waker.onMessage(msg({ text: "page" }));
    expect(calls).toEqual([]);
  });

  it("swallows failures, sync or async, and logs no sender", async () => {
    const lines: string[] = [];
    const sync = new BoxWaker({
      wake: () => {
        throw new TypeError("boom +99955550001");
      },
      log: (l) => lines.push(l),
    });
    expect(() => sync.onMessage(msg())).not.toThrow();
    const failing = new BoxWaker({
      wake: async () => Promise.reject(new Error("capacity")),
      log: (l) => lines.push(l),
    });
    failing.onMessage(msg());
    await new Promise((r) => setImmediate(r));
    expect(lines).toEqual(["box wake: TypeError", "box wake: Error"]);
  });
});
