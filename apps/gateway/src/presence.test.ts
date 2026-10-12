import type { ChannelAdapter, SendTarget } from "@rift/channels";
import { describe, expect, it } from "vitest";
import { ChatPresence, PRESENCE_TIMING } from "./presence.js";

/** A manual clock: timers run only when the test advances time. */
class Clock {
  now = 0;
  private seq = 0;
  private timers = new Map<number, { at: number; fn: () => void }>();
  setTimer = (fn: () => void, ms: number): unknown => {
    const id = ++this.seq;
    this.timers.set(id, { at: this.now + ms, fn });
    return id;
  };
  clearTimer = (id: unknown): void => {
    this.timers.delete(id as number);
  };
  get pending(): number {
    return this.timers.size;
  }
  async advance(ms: number): Promise<void> {
    const until = this.now + ms;
    for (;;) {
      await settle();
      const next = [...this.timers.entries()]
        .filter(([, t]) => t.at <= until)
        .toSorted((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
      if (!next) break;
      this.timers.delete(next[0]);
      this.now = next[1].at;
      next[1].fn();
    }
    this.now = until;
    await settle();
  }
}

const settle = () => new Promise<void>((r) => setImmediate(r));

/** Records what reaches the phone, in order, with the clock time. */
function setup(opts: { reads?: boolean } = {}) {
  const clock = new Clock();
  const seen: string[] = [];
  const at = (what: string) => seen.push(`${clock.now} ${what}`);
  const adapter: ChannelAdapter = {
    kind: "whatsapp",
    start: async () => undefined,
    stop: async () => undefined,
    send: async (_t, m) => {
      at(`send ${m.text}`);
      return { messageId: "out" };
    },
    typing: async (_t, state = "composing") => void at(state),
    // Allowlist mode: the adapter is built without read receipts, so markRead does nothing.
    markRead: async (_t, ids) => void (opts.reads === false ? undefined : at(`read ${ids}`)),
  };
  // random() = 0.5 puts every delay at the middle of its range.
  const presence = new ChatPresence(adapter, {
    random: () => 0.5,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  return { clock, seen, presence, adapter };
}

const PRIYA: SendTarget = { channel: "whatsapp", shard: 0, to: "+99955550001" };
const GROUP: SendTarget = { ...PRIYA, groupId: "120363000000000001@g.us" };
const READ = (PRESENCE_TIMING.readDelayMs[0] + PRESENCE_TIMING.readDelayMs[1]) / 2; // 1150
const TYPE = READ + (PRESENCE_TIMING.typingDelayMs[0] + PRESENCE_TIMING.typingDelayMs[1]) / 2;

describe("ChatPresence (read → typing → reply)", () => {
  it("reads after a short pause, then types, refreshing until the reply goes out", async () => {
    const { clock, seen, presence, adapter } = setup();
    presence.acknowledge(PRIYA, "m1", true);
    await clock.advance(20_000);
    const replyAt = clock.now;
    expect(await presence.beforeReply(PRIYA)).toBe(true);
    await adapter.send(PRIYA, { text: "hi" }, "k");
    await clock.advance(60_000);
    expect(seen).toEqual([
      `${READ} read m1`,
      `${TYPE} composing`,
      `${TYPE + PRESENCE_TIMING.typingRefreshMs} composing`,
      `${TYPE + 2 * PRESENCE_TIMING.typingRefreshMs} composing`,
      `${replyAt} send hi`,
    ]);
    expect(clock.pending).toBe(0);
  });

  it("a fast reply sends the read first, at once, and no typing", async () => {
    const { clock, seen, presence, adapter } = setup();
    presence.acknowledge(PRIYA, "m1", true);
    await clock.advance(300);
    expect(await presence.beforeReply(PRIYA)).toBe(false);
    await adapter.send(PRIYA, { text: "quick" }, "k");
    await clock.advance(30_000);
    expect(seen).toEqual(["300 read m1", "300 send quick"]);
  });

  it("a reply between the read and typing cancels the typing", async () => {
    const { clock, seen, presence } = setup();
    presence.acknowledge(PRIYA, "m1", true);
    await clock.advance(READ + 100);
    await presence.beforeReply(PRIYA);
    await clock.advance(30_000);
    expect(seen).toEqual([`${READ} read m1`]);
  });

  it("reads several quick messages together and keeps one typing session", async () => {
    const { clock, seen, presence } = setup();
    presence.acknowledge(PRIYA, "m1", true);
    await clock.advance(400);
    presence.acknowledge(PRIYA, "m2", true);
    await clock.advance(TYPE);
    expect(seen).toEqual([`${READ} read m1,m2`, `${TYPE} composing`]);
  });

  it("gives up after the max and sends paused when no reply came", async () => {
    const { clock, seen, presence } = setup();
    presence.acknowledge(GROUP, "g1", true);
    await clock.advance(PRESENCE_TIMING.typingMaxMs + 60_000);
    expect(seen.at(-1)).toBe(`${PRESENCE_TIMING.typingMaxMs} paused`);
    expect(seen.filter((s) => s.endsWith("composing")).length).toBeGreaterThan(10);
    expect(clock.pending).toBe(0);
  });

  it("without a turn: read only, never typing", async () => {
    const { clock, seen, presence } = setup();
    presence.acknowledge(PRIYA, "s1", false);
    await clock.advance(30_000);
    expect(seen).toEqual([`${READ} read s1`]);
  });

  it("allowlist mode (no read receipts) still shows typing on the same schedule", async () => {
    const { clock, seen, presence } = setup({ reads: false });
    presence.acknowledge(PRIYA, "m1", true);
    await clock.advance(TYPE);
    expect(seen).toEqual([`${TYPE} composing`]);
  });

  it("chats are independent, and a reply to one leaves the other typing", async () => {
    const { clock, seen, presence } = setup();
    presence.acknowledge(PRIYA, "m1", true);
    presence.acknowledge(GROUP, "g1", true);
    await clock.advance(TYPE);
    await presence.beforeReply({ to: GROUP.groupId ?? "", groupId: GROUP.groupId ?? "" });
    seen.length = 0;
    await clock.advance(PRESENCE_TIMING.typingRefreshMs);
    expect(seen).toEqual([`${TYPE + PRESENCE_TIMING.typingRefreshMs} composing`]);
  });

  it("stop() drops every timer", async () => {
    const { clock, seen, presence } = setup();
    presence.acknowledge(PRIYA, "m1", true);
    presence.stop();
    await clock.advance(200_000);
    expect(seen).toEqual([]);
    expect(clock.pending).toBe(0);
  });
});
