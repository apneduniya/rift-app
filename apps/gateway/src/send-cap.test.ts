import { describe, expect, it } from "vitest";
import { DailyCapReached, DailySendCap } from "./send-cap.js";

const limits = { soft: 10, hard: 15, warnAt: 0.8 };

function cap(start = "2026-10-17T23:00:00Z") {
  let now = new Date(start);
  const log: string[] = [];
  const c = new DailySendCap(
    (l) => log.push(l),
    limits,
    () => now,
  );
  const send = (proactive: boolean) => {
    c.check(proactive);
    c.record();
  };
  return { c, log, send, at: (iso: string) => void (now = new Date(iso)) };
}

describe("DailySendCap (ban hygiene)", () => {
  it("warns once at 80% of the soft cap", () => {
    const { c, log, send } = cap();
    for (let i = 0; i < 7; i++) send(true);
    expect(log).toEqual([]);
    send(true);
    send(true);
    expect(log).toEqual(["whatsapp: 8 sends today, 80% of the daily soft cap (10)"]);
    expect(c.sentToday).toBe(9);
  });

  it("over the soft cap blocks only proactive sends; replies still go", () => {
    const { c, log, send } = cap();
    for (let i = 0; i < 10; i++) send(false);
    expect(() => c.check(true)).toThrow(DailyCapReached);
    expect(() => c.check(true)).toThrow(DailyCapReached);
    expect(log.filter((l) => l.includes("soft cap reached"))).toHaveLength(1);
    send(false);
    expect(c.sentToday).toBe(11);
  });

  it("at the hard ceiling blocks everything, loudly, until 00:00 UTC", () => {
    const { c, log, send, at } = cap();
    for (let i = 0; i < 15; i++) send(false);
    expect(() => c.check(false)).toThrow(expect.objectContaining({ ceiling: "hard" }));
    expect(log.at(-1)).toMatch(/^whatsapp: HARD daily send ceiling reached \(15 sends today\)/);

    at("2026-10-18T00:00:01Z");
    expect(c.sentToday).toBe(0);
    expect(() => send(true)).not.toThrow();
  });
});
