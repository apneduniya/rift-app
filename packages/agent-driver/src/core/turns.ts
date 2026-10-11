/**
 * Turn identity and the terminal-event guarantee, in one place for both drivers (ADR-0016 §2a).
 *
 * rocky-proxy ran a long-lived session whose events carried no turn id, and a crashed Codex
 * app-server left the stream open forever. Here every turn gets a `TurnChannel` that stamps
 * `turnId` on every event and accepts exactly one terminal event (`result` or `error`); anything
 * after it is dropped. The `TurnScheduler` runs one turn at a time (queue / steer), enforces the
 * wall-clock budget, handles cancel, and closes any channel a driver left open.
 */
import { AsyncQueue } from "./async-queue.js";
import {
  type AgentEvent,
  type DriverEvent,
  type ErrorEvent,
  isTerminalEvent,
  type ResultEvent,
  type TerminalEvent,
} from "./events.js";
import { validateTurnRequest } from "./policy.js";
import type { TurnRequest } from "./types.js";

/** Why Rift stopped a turn. */
export type StopReason = "cancel" | "steer" | "timeout" | "close";

function stamp(event: AgentEvent, turnId: string): DriverEvent {
  return { ...event, turnId } as DriverEvent;
}

export class TurnChannel {
  private readonly queue = new AsyncQueue<DriverEvent>();
  private terminated = false;
  /** Set when Rift asked this turn to stop; decides the terminal event. */
  stopReason: StopReason | undefined;

  constructor(readonly turnId: string) {}

  get events(): AsyncIterable<DriverEvent> {
    return this.queue;
  }

  get finished(): boolean {
    return this.terminated;
  }

  /** Emit a non-terminal event; a terminal one is routed to `finish`. Ignored once finished. */
  emit(event: AgentEvent): void {
    if (this.terminated) return;
    if (isTerminalEvent(event)) {
      this.finish(event);
      return;
    }
    this.queue.push(stamp(event, this.turnId));
  }

  /** Emit the one terminal event and close the stream. Later calls are ignored. */
  finish(event: TerminalEvent): void {
    if (this.terminated) return;
    this.terminated = true;
    this.queue.push(stamp(event, this.turnId));
    this.queue.close();
  }

  /** The CLI reported a result. If Rift stopped the turn, that decides the terminal instead. */
  finishWithResult(result: ResultEvent): void {
    if (this.stopReason) {
      this.finishStopped(result);
      return;
    }
    this.finish(result);
  }

  /** Terminal event for a turn Rift stopped (or an `error` fallback when no reason is set). */
  finishStopped(from?: Partial<ResultEvent>): void {
    switch (this.stopReason) {
      case "timeout":
        this.finish(errorEvent("turn_timeout", "The turn ran past its wall-clock budget.", false));
        return;
      case "close":
        this.finish(errorEvent("closed", "The driver was closed.", false));
        return;
      case "cancel":
      case "steer":
        this.finish({
          type: "result",
          subtype: "interrupted",
          isError: false,
          usage: from?.usage,
          durationMs: from?.durationMs,
          numTurns: from?.numTurns,
        });
        return;
      default:
        this.finish(errorEvent("process_exited", "The CLI stopped without a result.", true));
    }
  }
}

export function errorEvent(code: ErrorEvent["code"], message: string, fatal: boolean): ErrorEvent {
  return { type: "error", code, message, fatal };
}

/** A running turn, as returned by a driver's starter. */
export interface TurnExecution {
  /** Ask the CLI to stop (interrupt first; the driver kills as a fallback). Idempotent. */
  stop(): void;
  /** Settles once the process is gone. The channel should be finished by then. */
  done: Promise<void>;
}

export type TurnStarter = (request: TurnRequest, channel: TurnChannel) => TurnExecution;

interface Entry {
  request: TurnRequest;
  channel: TurnChannel;
}

interface ActiveEntry extends Entry {
  execution: TurnExecution;
}

export class TurnScheduler {
  private readonly pending: Entry[] = [];
  private active: ActiveEntry | undefined;
  private closed = false;

  constructor(private readonly start: TurnStarter) {}

  turn(request: TurnRequest): AsyncIterable<DriverEvent> {
    const turnId = typeof request.turnId === "string" ? request.turnId : "";
    const channel = new TurnChannel(turnId);
    if (this.closed) {
      channel.finish(errorEvent("closed", "The driver was closed.", false));
      return channel.events;
    }
    const invalid = validateTurnRequest(request);
    if (invalid !== undefined) {
      channel.finish(errorEvent("invalid_request", invalid, false));
      return channel.events;
    }
    if (this.isKnown(turnId)) {
      channel.finish(
        errorEvent("duplicate_turn", `Turn ${turnId} is already queued or running.`, false),
      );
      return channel.events;
    }
    const entry = { request, channel };
    if (request.mode === "steer") {
      this.pending.unshift(entry);
      if (this.active) this.stopActive("steer");
    } else {
      this.pending.push(entry);
    }
    this.pump();
    return channel.events;
  }

  async cancel(turnId: string): Promise<void> {
    const index = this.pending.findIndex((e) => e.channel.turnId === turnId);
    if (index >= 0) {
      const [entry] = this.pending.splice(index, 1);
      if (entry) {
        entry.channel.stopReason = "cancel";
        entry.channel.finishStopped();
      }
      return;
    }
    const active = this.active;
    if (active?.channel.turnId === turnId) {
      this.stopActive("cancel");
      await active.execution.done.catch(() => undefined);
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const entry of this.pending.splice(0)) {
      entry.channel.stopReason = "close";
      entry.channel.finishStopped();
    }
    const active = this.active;
    if (active) {
      this.stopActive("close");
      await active.execution.done.catch(() => undefined);
    }
  }

  /** The turn currently running, if any. */
  get activeTurnId(): string | undefined {
    return this.active?.channel.turnId;
  }

  private isKnown(turnId: string): boolean {
    return (
      this.active?.channel.turnId === turnId ||
      this.pending.some((e) => e.channel.turnId === turnId)
    );
  }

  private stopActive(reason: StopReason): void {
    const active = this.active;
    if (!active) return;
    active.channel.stopReason ??= reason;
    active.execution.stop();
  }

  private pump(): void {
    if (this.active || this.closed) return;
    const next = this.pending.shift();
    if (!next) return;
    const { request, channel } = next;
    let execution: TurnExecution;
    try {
      execution = this.start(request, channel);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      channel.finish(errorEvent("spawn_failed", message, true));
      this.pump();
      return;
    }
    const entry: ActiveEntry = { request, channel, execution };
    this.active = entry;
    const timer = setTimeout(() => {
      if (this.active === entry) this.stopActive("timeout");
    }, request.wallClockMs);
    const settle = (failure?: unknown): void => {
      clearTimeout(timer);
      if (!channel.finished) {
        const detail = failure instanceof Error ? `: ${failure.message}` : "";
        if (channel.stopReason) channel.finishStopped();
        else
          channel.finish(
            errorEvent("protocol_error", `The turn ended without a result${detail}`, true),
          );
      }
      if (this.active === entry) this.active = undefined;
      this.pump();
    };
    execution.done.then(() => settle(), settle);
  }
}
