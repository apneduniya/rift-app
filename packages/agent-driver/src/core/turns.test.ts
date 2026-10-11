import { describe, expect, it } from "vitest";
import { collect } from "../testing/fake-process.js";
import type { DriverEvent } from "./events.js";
import { type TurnChannel, type TurnExecution, TurnScheduler } from "./turns.js";
import type { TurnRequest } from "./types.js";

function request(turnId: string, extra: Partial<TurnRequest> = {}): TurnRequest {
  return {
    turnId,
    prompt: "hello",
    mode: "queue",
    cwd: "/workspace/members/u1",
    mcp: { url: "https://toolhost.example.test/mcp", turnToken: "turn-token-fixture" },
    allowedTools: ["Read", "mcp__rift__send_to_user"],
    maxTurns: 8,
    wallClockMs: 60_000,
    ...extra,
  };
}

/** A controllable turn: the test decides when it emits and finishes. */
class ManualTurn implements TurnExecution {
  stops = 0;
  private resolve: () => void = () => undefined;
  readonly done = new Promise<void>((r) => {
    this.resolve = r;
  });
  constructor(readonly channel: TurnChannel) {}
  stop(): void {
    this.stops++;
  }
  end(): void {
    this.resolve();
  }
}

function harness() {
  const started: ManualTurn[] = [];
  const scheduler = new TurnScheduler((_req, channel) => {
    const t = new ManualTurn(channel);
    started.push(t);
    return t;
  });
  return { scheduler, started };
}

function terminals(events: DriverEvent[]): DriverEvent[] {
  return events.filter((e) => e.type === "result" || e.type === "error");
}

describe("TurnScheduler", () => {
  it("stamps turnId on every event and ends with exactly one terminal", async () => {
    const { scheduler, started } = harness();
    const stream = collect(scheduler.turn(request("t1")));
    const t = started[0]!;
    t.channel.emit({ type: "text_delta", text: "hi" });
    t.channel.emit({ type: "result", subtype: "success", isError: false, text: "hi" });
    t.channel.emit({ type: "text_delta", text: "late" });
    t.channel.emit({ type: "error", code: "process_exited", message: "late", fatal: true });
    t.end();
    const events = await stream;
    expect(events.every((e) => e.turnId === "t1")).toBe(true);
    expect(events.map((e) => e.type)).toEqual(["text_delta", "result"]);
  });

  it("closes a stream the driver left open with a fatal protocol_error", async () => {
    const { scheduler, started } = harness();
    const stream = collect(scheduler.turn(request("t1")));
    started[0]!.end();
    const events = await stream;
    expect(terminals(events)).toEqual([
      expect.objectContaining({ type: "error", code: "protocol_error", fatal: true }),
    ]);
  });

  it("closes the stream with an error when the execution rejects", async () => {
    const scheduler = new TurnScheduler(() => ({
      stop: () => undefined,
      done: Promise.reject(new Error("boom")),
    }));
    const events = await collect(scheduler.turn(request("t1")));
    expect(events).toEqual([
      expect.objectContaining({ type: "error", message: expect.stringContaining("boom") }),
    ]);
  });

  it("turns a throwing starter into spawn_failed and moves on", async () => {
    let n = 0;
    const scheduler = new TurnScheduler((_r, channel) => {
      if (n++ === 0) throw new Error("ENOENT");
      channel.finish({ type: "result", subtype: "success", isError: false });
      return { stop: () => undefined, done: Promise.resolve() };
    });
    const a = collect(scheduler.turn(request("a")));
    const b = collect(scheduler.turn(request("b")));
    expect((await a)[0]).toMatchObject({ type: "error", code: "spawn_failed", turnId: "a" });
    expect((await b)[0]).toMatchObject({ type: "result", turnId: "b" });
  });

  it("queues turns and runs them one at a time", async () => {
    const { scheduler, started } = harness();
    void collect(scheduler.turn(request("a")));
    const b = collect(scheduler.turn(request("b")));
    expect(started).toHaveLength(1);
    started[0]!.channel.finish({ type: "result", subtype: "success", isError: false });
    started[0]!.end();
    await new Promise((r) => setTimeout(r, 0));
    expect(started).toHaveLength(2);
    expect(started[1]!.channel.turnId).toBe("b");
    started[1]!.channel.finish({ type: "result", subtype: "success", isError: false });
    started[1]!.end();
    expect(terminals(await b)).toHaveLength(1);
  });

  it("steer interrupts the running turn, which ends interrupted, then runs next", async () => {
    const { scheduler, started } = harness();
    const a = collect(scheduler.turn(request("a")));
    void collect(scheduler.turn(request("q")));
    void collect(scheduler.turn(request("s", { mode: "steer" })));
    expect(started[0]!.stops).toBe(1);
    // The CLI reports its own (error) result after the interrupt; Rift's stop reason wins.
    started[0]!.channel.finishWithResult({ type: "result", subtype: "error", isError: true });
    started[0]!.end();
    expect(terminals(await a)).toEqual([
      expect.objectContaining({ type: "result", subtype: "interrupted", turnId: "a" }),
    ]);
    await new Promise((r) => setTimeout(r, 0));
    expect(started[1]!.channel.turnId).toBe("s");
  });

  it("cancels a queued turn without starting it", async () => {
    const { scheduler, started } = harness();
    void collect(scheduler.turn(request("a")));
    const b = collect(scheduler.turn(request("b")));
    await scheduler.cancel("b");
    expect(await b).toEqual([
      expect.objectContaining({ type: "result", subtype: "interrupted", turnId: "b" }),
    ]);
    expect(started).toHaveLength(1);
  });

  it("cancels the running turn and waits for it to end", async () => {
    const { scheduler, started } = harness();
    const a = collect(scheduler.turn(request("a")));
    const cancelled = scheduler.cancel("a");
    expect(started[0]!.stops).toBe(1);
    started[0]!.channel.finishStopped();
    started[0]!.end();
    await cancelled;
    expect(terminals(await a)[0]).toMatchObject({ subtype: "interrupted" });
  });

  it("ignores cancel for unknown turn ids", async () => {
    const { scheduler } = harness();
    await expect(scheduler.cancel("nope")).resolves.toBeUndefined();
  });

  it("ends a turn that runs past wallClockMs with turn_timeout", async () => {
    const { scheduler, started } = harness();
    const a = collect(scheduler.turn(request("a", { wallClockMs: 5 })));
    await new Promise((r) => setTimeout(r, 20));
    expect(started[0]!.stops).toBe(1);
    started[0]!.channel.finishStopped();
    started[0]!.end();
    expect(terminals(await a)[0]).toMatchObject({ type: "error", code: "turn_timeout" });
  });

  it("rejects duplicate turn ids while queued or running", async () => {
    const { scheduler } = harness();
    void collect(scheduler.turn(request("a")));
    const dup = await collect(scheduler.turn(request("a")));
    expect(dup).toEqual([expect.objectContaining({ type: "error", code: "duplicate_turn" })]);
  });

  it("rejects invalid requests, including denied tools", async () => {
    const { scheduler, started } = harness();
    const events = await collect(
      scheduler.turn(request("a", { allowedTools: ["Read", "Bash(ls:*)"] })),
    );
    expect(events).toEqual([expect.objectContaining({ type: "error", code: "invalid_request" })]);
    expect(started).toHaveLength(0);
  });

  it("close ends queued turns with closed and stops the running one", async () => {
    const { scheduler, started } = harness();
    const a = collect(scheduler.turn(request("a")));
    const b = collect(scheduler.turn(request("b")));
    const closing = scheduler.close();
    started[0]!.channel.finishStopped();
    started[0]!.end();
    await closing;
    expect(terminals(await a)[0]).toMatchObject({ code: "closed" });
    expect(terminals(await b)[0]).toMatchObject({ code: "closed" });
    expect(terminals(await collect(scheduler.turn(request("c"))))[0]).toMatchObject({
      code: "closed",
    });
  });
});
