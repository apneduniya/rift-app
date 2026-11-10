import type {
  BoxAccess,
  BoxHandle,
  BoxPricing,
  BoxProvider,
  BoxSpec,
  BoxStarted,
  BoxState,
} from "./provider.js";
import type { BoxClass, BoxUsage, SizingSignals } from "./sizing.js";
import type {
  BoxRecord,
  BoxRecordPatch,
  BoxSecrets,
  BoxStartRecord,
  BoxStore,
  FleetUsage,
} from "./store.js";
import type { HouseholdActivity } from "./warm.js";

/**
 * Test doubles: an in-memory provider whose boxes are whatever URLs the test maps them to, and an
 * in-memory store with households and plans. Never used by the services.
 */
export class FakeBoxProvider implements BoxProvider {
  readonly driver = "fake";
  readonly calls: Array<{ op: string; boxId: string }> = [];
  readonly state = new Map<string, BoxState>();
  readonly tokens = new Map<string, string>();
  readonly specs: BoxSpec[] = [];
  /** Make `stop` throw (e.g. the substrate already stopped it on its own). */
  failStop = false;
  /** Set to make the fake substrate able to start a box at another size. */
  resizable = false;
  /** Make every start keep this size whatever `spec.size` asks (e.g. a refused shrink). */
  keepSize: BoxClass | undefined;
  /** Make every start report that the agent's token had to be installed again (OT-055). */
  tokenReinstalled = false;
  /** Make every start report that the template's system files had to be put back (OT-056). */
  systemRepaired = false;
  /** Prices and start limit, for the warm window's fleet rules (unset: free, no limit). */
  pricing: BoxPricing | undefined;
  private next = 1;

  constructor(private readonly urlFor: (boxId: string) => string = (id) => `http://box-${id}`) {}

  async create(spec: BoxSpec): Promise<{ externalId: string } & BoxStarted> {
    this.calls.push({ op: "create", boxId: spec.boxId });
    this.specs.push(spec);
    const externalId = `fake-${this.next++}`;
    this.state.set(externalId, "running");
    this.tokens.set(externalId, spec.agentToken);
    return { externalId };
  }
  async start(box: BoxHandle, spec: BoxSpec): Promise<BoxStarted> {
    this.calls.push({ op: "start", boxId: box.boxId });
    this.specs.push(spec);
    this.state.set(box.externalId, "running");
    this.tokens.set(box.externalId, spec.agentToken);
    return {
      ...(this.keepSize ? { size: this.keepSize } : {}),
      ...(this.tokenReinstalled ? { tokenReinstalled: true as const } : {}),
      ...(this.systemRepaired ? { systemRepaired: true as const } : {}),
    };
  }
  /** The size each create or start asked for, in order. */
  sizes(): Array<BoxClass | undefined> {
    return this.specs.map((s) => s.size);
  }
  async stop(box: BoxHandle): Promise<void> {
    this.calls.push({ op: "stop", boxId: box.boxId });
    if (this.failStop) throw new Error("conflict");
    this.state.set(box.externalId, "stopped");
  }
  /** Make `destroy` throw this (e.g. the substrate's API failing). */
  failDestroy: Error | undefined;
  async destroy(box: BoxHandle): Promise<void> {
    this.calls.push({ op: "destroy", boxId: box.boxId });
    if (this.failDestroy) throw this.failDestroy;
    this.state.delete(box.externalId);
  }
  async status(box: BoxHandle): Promise<BoxState> {
    return this.state.get(box.externalId) ?? "missing";
  }
  async endpoint(box: BoxHandle): Promise<BoxAccess> {
    return { url: this.urlFor(box.boxId), workspaceRoot: `/workspace-${box.boxId}`, ...this.route };
  }
  /** Route secrets every endpoint carries (e.g. a cookie header, like Boat). */
  route: Pick<BoxAccess, "query" | "headers"> = {};
  ops(): string[] {
    return this.calls.map((c) => c.op);
  }
}

interface Plan {
  owner: string;
  provider: "claude" | "codex";
  householdId: string;
  shared: boolean;
}

export class MemoryBoxStore implements BoxStore {
  readonly boxes = new Map<string, BoxRecord & { householdId: string }>();
  /** user → households, first is their own. */
  readonly households = new Map<string, string[]>();
  readonly plans: Plan[] = [];
  readonly starts: Array<BoxStartRecord & { boxId: string }> = [];
  /** What `signals` reports for every box (tests set it). */
  signalsFor: SizingSignals = {
    signedInMembers: 1,
    activeTurns: 0,
    routinesDue: 0,
    pendingTranscriptions: 0,
  };
  /** The clock `claimResize` stamps with. */
  now: () => Date = () => new Date();
  /** What `activity` reports per box (tests set it); unset boxes have none. */
  readonly activityFor = new Map<string, HouseholdActivity>();
  /** What `fleetUsage` reports (tests set it). */
  fleet: FleetUsage = { hoursByClass: {}, starts: 0 };
  /** Boxes whose open run `recordStop` closed, in order. */
  readonly stops: string[] = [];
  private next = 1;

  household(id: string, ...members: string[]): void {
    for (const m of members) this.households.set(m, [...(this.households.get(m) ?? []), id]);
  }
  plan(owner: string, provider: "claude" | "codex", shared = false): void {
    const householdId = this.homeOf(owner);
    this.plans.push({ owner, provider, householdId, shared });
  }

  async ensureMine(userId: string, driver: string, newSecrets: () => BoxSecrets) {
    const householdId = this.homeOf(userId);
    const existing = this.liveBox(householdId);
    if (existing) return existing;
    const box = {
      id: `box-${this.next++}`,
      householdId,
      driver,
      externalId: null,
      status: "new" as const,
      endpoint: null,
      workspaceRoot: null,
      secrets: newSecrets(),
      lastUsedAt: new Date(0),
      size: null,
      usage: null,
      resizedAt: null,
      destroyRequestedAt: null,
    };
    this.boxes.set(box.id, box);
    return box;
  }
  async forTurn(userId: string, provider: "claude" | "codex") {
    const mine = this.households.get(userId) ?? [];
    const plan =
      this.plans.find((p) => p.owner === userId && p.provider === provider) ??
      this.plans.find((p) => p.provider === provider && p.shared && mine.includes(p.householdId));
    if (!plan) return null;
    const householdId = plan.owner === userId ? this.homeOf(userId) : plan.householdId;
    return { account: plan.owner, box: this.liveBox(householdId) ?? null };
  }
  async get(id: string) {
    return this.boxes.get(id) ?? null;
  }
  async save(id: string, patch: BoxRecordPatch): Promise<void> {
    const box = this.boxes.get(id);
    // Like the database: a destroyed box, or one being destroyed, is never brought back.
    if (!box || box.status === "destroyed") return;
    if (box.destroyRequestedAt && patch.status !== "stopped") return;
    this.boxes.set(id, { ...box, ...patch });
  }
  async touch(id: string): Promise<void> {
    const box = this.boxes.get(id);
    if (box) this.boxes.set(id, { ...box, lastUsedAt: this.now() });
  }
  async idle(before: Date) {
    return [...this.boxes.values()].filter((b) => b.status === "running" && b.lastUsedAt < before);
  }
  async stale(before: Date) {
    const out: BoxRecord[] = [];
    for (const b of this.boxes.values())
      if (b.status === "stopped" && b.lastUsedAt < before && (await this.signedIn(b.id)))
        out.push(b);
    return out;
  }
  async signedIn(id: string): Promise<boolean> {
    const box = this.boxes.get(id);
    return Boolean(box && this.plans.some((p) => this.homeOf(p.owner) === box.householdId));
  }

  async signals(_id: string, _horizon: Date): Promise<SizingSignals> {
    return { ...this.signalsFor };
  }
  async recordStart(id: string, start: BoxStartRecord): Promise<void> {
    this.starts.push({ boxId: id, ...start });
    const box = this.boxes.get(id);
    if (box) this.boxes.set(id, { ...box, size: start.class });
  }
  async saveUsage(id: string, usage: BoxUsage): Promise<void> {
    const box = this.boxes.get(id);
    if (box) this.boxes.set(id, { ...box, usage });
  }
  async claimResize(id: string, before: Date): Promise<boolean> {
    const box = this.boxes.get(id);
    if (!box || (box.resizedAt && box.resizedAt >= before)) return false;
    this.boxes.set(id, { ...box, resizedAt: this.now() });
    return true;
  }

  async recordStop(id: string): Promise<void> {
    this.stops.push(id);
  }
  async activity(id: string, _since: Date, _recentSince: Date) {
    return this.activityFor.get(id) ?? null;
  }
  async fleetUsage(_since: Date, _startsSince: Date, _maxOpenMs: number): Promise<FleetUsage> {
    return this.fleet;
  }
  /** Sign-ins waiting to be removed, per box (people who left its family). */
  readonly removals = new Map<string, string[]>();
  /** Every `accountRemoved` call, in order. */
  readonly removalResults: Array<{ boxId: string; account: string; ok: boolean }> = [];
  async removalsDue(id: string): Promise<string[]> {
    return [...(this.removals.get(id) ?? [])];
  }
  async accountRemoved(id: string, account: string, ok: boolean): Promise<void> {
    this.removalResults.push({ boxId: id, account, ok });
    if (ok)
      this.removals.set(
        id,
        (this.removals.get(id) ?? []).filter((a) => a !== account),
      );
  }
  async withRemovals(): Promise<BoxRecord[]> {
    return [...this.boxes.values()].filter(
      (b) => b.status === "running" && (this.removals.get(b.id)?.length ?? 0) > 0,
    );
  }

  /** Closing a family: queue its box for deletion (what `end_household_membership` does). */
  closeFamilyOf(boxId: string): void {
    const box = this.boxes.get(boxId);
    if (box) this.boxes.set(boxId, { ...box, destroyRequestedAt: this.now() });
  }
  /** Per box: failed attempts and the last error code; and boxes the retry backoff holds back. */
  readonly destroyFailures = new Map<string, { attempts: number; error: string }>();
  readonly destroyBackoff = new Set<string>();
  async toDestroy(): Promise<BoxRecord[]> {
    return [...this.boxes.values()].filter(
      (b) => b.destroyRequestedAt && b.status !== "destroyed" && !this.destroyBackoff.has(b.id),
    );
  }
  async destroyed(id: string): Promise<void> {
    const box = this.boxes.get(id);
    if (!box || box.status === "destroyed") return;
    this.boxes.set(id, { ...box, status: "destroyed", endpoint: null, workspaceRoot: null });
    this.removals.delete(id);
  }
  async destroyFailed(id: string, error: string): Promise<number> {
    const attempts = (this.destroyFailures.get(id)?.attempts ?? 0) + 1;
    this.destroyFailures.set(id, { attempts, error });
    this.destroyBackoff.add(id);
    return attempts;
  }

  private homeOf(userId: string): string {
    const first = this.households.get(userId)?.[0];
    if (first) return first;
    const own = `home-${userId}`;
    this.households.set(userId, [own]);
    return own;
  }
  private liveBox(householdId: string) {
    return [...this.boxes.values()].find(
      (b) => b.householdId === householdId && b.status !== "destroyed",
    );
  }
}
