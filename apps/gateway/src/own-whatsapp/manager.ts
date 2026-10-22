import type { ReadOnlySocketFactory } from "@rift/channels";
import type { KeyProvider } from "@rift/crypto";
import {
  type Database,
  gwOwnWaPurge,
  gwOwnWaSessions,
  type OwnWaSessionRow,
  withSystem,
} from "@rift/db";
import type { SessionLocks } from "./locks.js";
import { OwnWaSession } from "./session.js";

export const DEFAULT_RETENTION_DAYS = 60;

export interface OwnWaManagerOptions {
  db: Database;
  keys: KeyProvider;
  socketFactory: ReadOnlySocketFactory;
  locks: SessionLocks;
  log: (line: string) => void;
  /** Otie's own numbers (E.164), refused as a parent's phone. */
  otieNumbers?: readonly string[];
  pollMs?: number;
  pickedMs?: number;
  /** Tests build sessions with their own clock or backoff. */
  sessionFor?: (row: OwnWaSessionRow, onEnded: () => void) => OwnWaSession;
}

/**
 * Runs every linked-phone session this gateway can lock (ADR-0030 §4; a parent may link several).
 * Every few seconds it reads which sessions should run: it starts the new ones it can lock, and
 * logs out and closes the ones unlinked in the portal. It also refreshes each session's picked groups. It
 * never sends, never starts a turn and never wakes a box. Retention runs on its own
 * (`startOwnWaRetention`), even when the kill switch is off.
 */
export class OwnWaManager {
  private readonly running = new Map<string, { session: OwnWaSession; lockNo: number }>();
  private readonly timers: ReturnType<typeof setInterval>[] = [];
  private ticking = false;
  private stopped = false;
  private lastPicked = 0;

  constructor(private readonly opts: OwnWaManagerOptions) {
    opts.locks.onLost(() => {
      opts.log("own whatsapp: session locks lost; closing every personal session");
      void this.closeAll();
    });
  }

  /** Personal sessions running here, and how many are linked (for `/health`). */
  counts(): { sessions: number; linked: number } {
    let linked = 0;
    for (const { session } of this.running.values()) if (session.isLinked) linked++;
    return { sessions: this.running.size, linked };
  }

  session(sessionId: string): OwnWaSession | undefined {
    return this.running.get(sessionId)?.session;
  }

  start(): void {
    const poll = this.opts.pollMs ?? 5_000;
    this.timers.push(setInterval(() => void this.tick(), poll));
    void this.tick();
  }

  async tick(now = Date.now()): Promise<void> {
    if (this.ticking || this.stopped) return;
    this.ticking = true;
    try {
      const rows = await withSystem(this.opts.db, (tx) => gwOwnWaSessions(tx));
      const wanted = new Map(rows.map((r) => [r.sessionId, r]));
      for (const [id, entry] of this.running) {
        if (wanted.has(id)) continue;
        // Unlinked in the portal (keys already wiped): log the device out over the open socket.
        this.running.delete(id);
        await entry.session.stop("logout");
        await this.opts.locks.unlock(entry.lockNo);
      }
      for (const row of rows) {
        if (this.running.has(row.sessionId) || this.stopped) continue;
        if (!(await this.opts.locks.tryLock(row.lockNo))) continue;
        const session = this.build(row);
        this.running.set(row.sessionId, { session, lockNo: row.lockNo });
        await session.start().catch((e: unknown) => {
          this.opts.log(
            `own whatsapp ${session.id}: start failed (${e instanceof Error ? e.name : "error"})`,
          );
          void this.drop(row.sessionId);
        });
      }
      if (now - this.lastPicked >= (this.opts.pickedMs ?? 15_000)) {
        this.lastPicked = now;
        for (const { session } of this.running.values()) await session.refreshPicked();
      }
    } catch (e: unknown) {
      this.opts.log(`own whatsapp: poll failed (${e instanceof Error ? e.name : "error"})`);
    } finally {
      this.ticking = false;
    }
  }

  /** Gateway shutdown or the kill switch: close sockets, keep every link (they resume later). */
  async stop(): Promise<void> {
    this.stopped = true;
    for (const t of this.timers) clearInterval(t);
    await this.closeAll();
    await this.opts.locks.close();
  }

  private async closeAll(): Promise<void> {
    const entries = [...this.running.values()];
    this.running.clear();
    for (const { session, lockNo } of entries) {
      await session.stop("close");
      await this.opts.locks.unlock(lockNo);
    }
  }

  private async drop(sessionId: string): Promise<void> {
    const entry = this.running.get(sessionId);
    if (!entry) return;
    this.running.delete(sessionId);
    await entry.session.stop("close");
    await this.opts.locks.unlock(entry.lockNo);
  }

  private build(row: OwnWaSessionRow): OwnWaSession {
    const onEnded = () => void this.drop(row.sessionId);
    return (
      this.opts.sessionFor?.(row, onEnded) ??
      new OwnWaSession({
        row,
        db: this.opts.db,
        keys: this.opts.keys,
        socketFactory: this.opts.socketFactory,
        log: this.opts.log,
        ...(this.opts.otieNumbers ? { otieNumbers: this.opts.otieNumbers } : {}),
        onEnded,
      })
    );
  }
}

/**
 * The retention sweep (ADR-0030 §8): messages older than `days` go, and pairings nobody finished
 * end. Hourly and at start, whatever the kill switch or the driver says, so a pause never keeps
 * other people's messages longer. Returns a stop function.
 */
export function startOwnWaRetention(opts: {
  db: Database;
  days: number;
  log: (line: string) => void;
  everyMs?: number;
}): () => void {
  const run = async () => {
    try {
      const n = await withSystem(opts.db, (tx) => gwOwnWaPurge(tx, opts.days));
      if (n > 0) opts.log(`own whatsapp: retention removed ${n} messages`);
    } catch (e: unknown) {
      opts.log(`own whatsapp: retention failed (${e instanceof Error ? e.name : "error"})`);
    }
  };
  void run();
  const timer = setInterval(() => void run(), opts.everyMs ?? 3_600_000);
  return () => clearInterval(timer);
}

/**
 * The ops kill switch (ADR-0030 §11): on unless `OWN_WA_READ=0`. Off closes the sockets and hides
 * the read tool; links, picks and stored messages stay.
 */
export const ownWaEnabled = (env: Readonly<Record<string, string | undefined>>): boolean =>
  env["OWN_WA_READ"] !== "0";

/** Retention in days from `OWN_WA_RETENTION_DAYS` (default 60, at least 1). */
export function retentionDays(env: Readonly<Record<string, string | undefined>>): number {
  const n = Number(env["OWN_WA_RETENTION_DAYS"] ?? DEFAULT_RETENTION_DAYS);
  return Number.isInteger(n) && n >= 1 ? n : DEFAULT_RETENTION_DAYS;
}
