import type {
  BoxRecord,
  BoxRecordPatch,
  BoxSecrets,
  BoxStartRecord,
  BoxStore,
  BoxUsage,
  FleetUsage,
  HouseholdActivity,
  SizingSignals,
} from "@rift/box-manager";
import { decrypt, encrypt, type KeyProvider } from "@rift/crypto";
import {
  boxAccountRemovalsDue,
  boxAccountRemoved,
  boxesToDestroy,
  boxesWithRemovals,
  boxDestroyed,
  boxDestroyFailed,
  type BoxRow,
  boxActivity,
  boxFleetUsage,
  boxForTurn,
  boxSignedIn,
  boxSizingSignals,
  claimBoxResize,
  type Database,
  ensureMyBox,
  getBox,
  idleBoxes,
  recordBoxStart,
  recordBoxStop,
  saveBox,
  saveBoxUsage,
  staleBoxes,
  touchBox,
  withSystem,
  withUser,
} from "@rift/db";
import { uuidv7 } from "@rift/core";
import { z } from "zod";

const Secrets = z.object({
  agentToken: z.string().min(24),
  query: z.record(z.string(), z.string()).optional(),
  /** Route headers, e.g. Boat's `Cookie: _port_auth=<route token>`. */
  headers: z.record(z.string(), z.string()).optional(),
});

/**
 * Boxes in Postgres (`app.boxes`, system-only, ADR-0016 §1a). Box secrets are `@rift/crypto`
 * envelopes bound to the row id; plaintext exists only in this process's memory.
 */
export class DbBoxStore implements BoxStore {
  constructor(
    private readonly db: Database,
    private readonly keys: KeyProvider,
  ) {}

  async ensureMine(
    userId: string,
    driver: string,
    newSecrets: () => BoxSecrets,
  ): Promise<BoxRecord> {
    const id = uuidv7();
    const secretEnvelope = await this.seal(id, newSecrets());
    const row = await withUser(this.db, userId, (tx) =>
      ensureMyBox(tx, { id, driver, secretEnvelope }),
    );
    return this.open(row);
  }

  async forTurn(userId: string, provider: "claude" | "codex") {
    const target = await withUser(this.db, userId, (tx) => boxForTurn(tx, provider));
    if (!target) return null;
    const box = target.boxId ? await this.get(target.boxId) : null;
    return { account: target.accountUserId, box };
  }

  async get(id: string): Promise<BoxRecord | null> {
    const row = await withSystem(this.db, (tx) => getBox(tx, id));
    return row ? this.open(row) : null;
  }

  async save(id: string, patch: BoxRecordPatch): Promise<void> {
    const { secrets, ...rest } = patch;
    const secretEnvelope = secrets ? await this.seal(id, secrets) : undefined;
    await withSystem(this.db, (tx) =>
      saveBox(tx, id, {
        ...(rest.status ? { status: rest.status } : {}),
        ...(rest.externalId ? { externalId: rest.externalId } : {}),
        ...(rest.endpoint ? { endpoint: rest.endpoint } : {}),
        ...(rest.workspaceRoot ? { workspaceRoot: rest.workspaceRoot } : {}),
        ...(secretEnvelope ? { secretEnvelope } : {}),
      }),
    );
  }

  async touch(id: string): Promise<void> {
    await withSystem(this.db, (tx) => touchBox(tx, id));
  }

  async idle(before: Date): Promise<BoxRecord[]> {
    const rows = await withSystem(this.db, (tx) => idleBoxes(tx, before));
    return Promise.all(rows.map((r) => this.open(r)));
  }

  async stale(before: Date): Promise<BoxRecord[]> {
    const rows = await withSystem(this.db, (tx) => staleBoxes(tx, before));
    return Promise.all(rows.map((r) => this.open(r)));
  }

  async signedIn(id: string): Promise<boolean> {
    return withSystem(this.db, (tx) => boxSignedIn(tx, id));
  }

  async signals(id: string, horizon: Date): Promise<SizingSignals> {
    return withSystem(this.db, (tx) => boxSizingSignals(tx, id, horizon));
  }

  async recordStart(id: string, start: BoxStartRecord): Promise<void> {
    await withSystem(this.db, (tx) => recordBoxStart(tx, id, start));
  }

  async saveUsage(id: string, usage: BoxUsage): Promise<void> {
    await withSystem(this.db, (tx) =>
      saveBoxUsage(tx, id, {
        class: usage.class,
        peakBytes: usage.peakMemoryBytes,
        oomKills: usage.oomKills,
        oomStreak: usage.oomStreak,
        at: usage.at,
      }),
    );
  }

  async claimResize(id: string, before: Date): Promise<boolean> {
    return withSystem(this.db, (tx) => claimBoxResize(tx, id, before));
  }

  async recordStop(id: string): Promise<void> {
    await withSystem(this.db, (tx) => recordBoxStop(tx, id));
  }

  async activity(id: string, since: Date, recentSince: Date): Promise<HouseholdActivity | null> {
    return withSystem(this.db, (tx) => boxActivity(tx, id, since, recentSince));
  }

  async fleetUsage(since: Date, startsSince: Date, maxOpenMs: number): Promise<FleetUsage> {
    return withSystem(this.db, (tx) => boxFleetUsage(tx, since, startsSince, maxOpenMs));
  }

  async removalsDue(id: string): Promise<string[]> {
    return withSystem(this.db, (tx) => boxAccountRemovalsDue(tx, id));
  }

  async accountRemoved(id: string, account: string, ok: boolean): Promise<void> {
    await withSystem(this.db, (tx) => boxAccountRemoved(tx, id, account, ok));
  }

  async withRemovals(): Promise<BoxRecord[]> {
    const rows = await withSystem(this.db, (tx) => boxesWithRemovals(tx));
    return Promise.all(rows.map((r) => this.open(r)));
  }

  async toDestroy(): Promise<BoxRecord[]> {
    const rows = await withSystem(this.db, (tx) => boxesToDestroy(tx, 10));
    return Promise.all(rows.map((r) => this.open(r)));
  }

  async destroyed(id: string): Promise<void> {
    await withSystem(this.db, (tx) => boxDestroyed(tx, id));
  }

  async destroyFailed(id: string, error: string): Promise<number> {
    return withSystem(this.db, (tx) => boxDestroyFailed(tx, id, error));
  }

  private seal(id: string, secrets: BoxSecrets): Promise<string> {
    return encrypt(this.keys, JSON.stringify(secrets), { table: "boxes", id });
  }

  private async open(row: BoxRow): Promise<BoxRecord> {
    const plain = await decrypt(this.keys, row.secretEnvelope, { table: "boxes", id: row.id });
    return {
      id: row.id,
      driver: row.driver,
      externalId: row.externalId,
      status: row.status,
      endpoint: row.endpoint,
      workspaceRoot: row.workspaceRoot,
      secrets: Secrets.parse(JSON.parse(plain)),
      lastUsedAt: row.lastUsedAt,
      size: row.sizeClass,
      resizedAt: row.resizedAt,
      destroyRequestedAt: row.destroyRequestedAt,
      usage: row.usage
        ? {
            class: row.usage.class,
            peakMemoryBytes: row.usage.peakBytes,
            oomKills: row.usage.oomKills,
            oomStreak: row.usage.oomStreak,
            at: row.usage.at,
          }
        : null,
    };
  }
}
