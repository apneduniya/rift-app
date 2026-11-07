import {
  type BoxAccess,
  type BoxClass,
  type BoxHandle,
  type BoxPricing,
  type BoxProvider,
  type BoxSpec,
  type BoxStarted,
  type BoxState,
  BoxUnavailable,
} from "@rift/box-manager";
import {
  BoatApi,
  BoatApiError,
  type BoatApiOptions,
  type BoatSandbox,
  type MachineType,
  type SandboxState,
} from "./api.js";

/**
 * Boat as a box substrate (ADR-0016 §6a): one Boat sandbox per household box, created from Rift's
 * box template (a Boat named snapshot made by `apps/box/deploy/boat/bootstrap.sh`), with no account
 * secrets (`noEnv`) and command monitoring off. The box agent runs in the sandbox as a systemd
 * service and is reached through Boat's token-gated HTTPS route to its port.
 *
 * Verified against https://boat.dev/openapi.yaml and docs.boat.dev on 2026-10-17. Not verifiable
 * without an account, so isolated here and listed in the runbook as spike items: whether Boat's
 * route proxy forwards the `Authorization` header (the agent also accepts `X-Rift-Box-Token`) and
 * how long it keeps a streamed `/turn` response open.
 */
export interface BoatBoxProviderOptions extends BoatApiOptions {
  /** Named snapshot of the box template, e.g. `rift-box-v1`. */
  template: string;
  /**
   * Deprecated, for testing only (`BOAT_MACHINE_TYPE`): every box at this one type, whatever
   * class the manager asks for. Unset: dynamic sizing (`CLASS_TYPES`).
   */
  machineType?: MachineType | undefined;
  /**
   * What the `large` class runs on: `large` (8 vCPU, 16 GB), or `xlarge` (16 vCPU, 32 GB) only
   * when explicitly allowed (`BOAT_LARGE_TYPE=xlarge`; needs Boat's $100 plan).
   */
  largeType?: "large" | "xlarge" | undefined;
  /**
   * Boat's own auto-stop, a safety net behind the manager's idle stop: it counts from the last
   * resume or PATCH, not from activity, so the manager pushes it back on every use.
   */
  safetyTtlSeconds?: number;
  /** The box agent's port inside the sandbox (systemd unit in the template). */
  agentPort?: number;
  /** Boat snapshots only /home/user (and system changes), so the workspace lives there. */
  workspaceRoot?: string;
  readyTimeoutMs?: number;
  /**
   * How often to read the sandbox's state while it comes up (`BOAT_POLL_MS`, default 500). Boat
   * answered `429 IP_RATE_LIMIT_EXCEEDED` once at about 2 requests a second (spike 2026-10-18), so
   * stay at or above 500.
   */
  pollMs?: number;
  /**
   * Starts the account may make per 24 hours (`BOAT_STARTS_PER_DAY`): 200 on the $20 plan, 840 on
   * the $100 plan (https://docs.boat.dev/limits.md, read 2026-10-18). For the warm window's start
   * pressure rule.
   */
  startsPerDay?: number;
  sleep?: (ms: number) => Promise<void>;
}

const UP: readonly SandboxState[] = ["ready", "idle", "running"];
const STARTING: readonly SandboxState[] = ["init", "provisioning", "provisioned", "cloning"];
const STOPPED: readonly SandboxState[] = ["archiving", "archived"];
/** The template's root-owned helper that moves the token into the agent's EnvironmentFile. */
const INSTALL_TOKEN = "sudo /opt/rift/bin/rift-install-token /tmp/rift-box-token.env";
const HAS_TOKEN = "test -f /etc/rift/box.env";
const INSTALL_TOKEN_IF_MISSING = `${HAS_TOKEN} && rm -f /tmp/rift-box-token.env || ${INSTALL_TOKEN}`;

/**
 * Size classes → Boat machine types (https://docs.boat.dev/machines.md, read 2026-10-18):
 * small 2 vCPU / 4 GB $0.018/h, default 4 / 8 $0.036/h, large 8 / 16 $0.072/h. `xlarge`
 * (16 / 32, $0.200/h, $100 plan) only through `largeType`. No GPU on any size.
 */
export const CLASS_TYPES: Readonly<Record<BoxClass, MachineType>> = {
  small: "small",
  standard: "default",
  large: "large",
};
/** Boat's price per running hour by type (https://docs.boat.dev/pricing.md, read 2026-10-18). */
export const TYPE_HOURLY_USD: Readonly<Record<MachineType, number>> = {
  small: 0.018,
  default: 0.036,
  large: 0.072,
  xlarge: 0.2,
};
const CLASS_HOURLY_USD: Readonly<Record<BoxClass, number>> = {
  small: TYPE_HOURLY_USD[CLASS_TYPES.small],
  standard: TYPE_HOURLY_USD[CLASS_TYPES.standard],
  large: TYPE_HOURLY_USD[CLASS_TYPES.large],
};
const TYPE_CLASSES: Readonly<Record<MachineType, BoxClass>> = {
  small: "small",
  default: "standard",
  large: "large",
  xlarge: "large",
};
/**
 * A resume onto another type that Boat refuses for the type itself: the sandbox "stays exactly as
 * it was", so it resumes at its current type instead (https://docs.boat.dev/machines/change-size.md,
 * https://docs.boat.dev/limits.md).
 */
const TYPE_REFUSED = [
  "type_too_small",
  "machine_class_plan_required",
  "trial_machine_class_not_allowed",
];

export class BoatBoxProvider implements BoxProvider {
  readonly driver = "boat";
  /** Boat resizes on resume: stop, then resume with a new `type`. */
  readonly resizable = true;
  /** Boat's prices per running hour and the plan's start limit, for the fleet's cost cap. */
  readonly pricing: BoxPricing;
  private readonly api: BoatApi;
  private readonly ttl: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly opts: BoatBoxProviderOptions) {
    if (!opts.template) throw new Error("BOAT_TEMPLATE is not set");
    this.api = new BoatApi(opts);
    this.ttl = opts.safetyTtlSeconds ?? 30 * 60;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.pricing = {
      hourlyUsd: {
        ...CLASS_HOURLY_USD,
        ...(opts.largeType === "xlarge" ? { large: TYPE_HOURLY_USD.xlarge } : {}),
      },
      startsPerDay: opts.startsPerDay ?? 200,
    };
  }

  async create(spec: BoxSpec): Promise<{ externalId: string } & BoxStarted> {
    // The class decides the type; the manager always passes one.
    const type = this.typeFor(spec.size);
    if (!type) throw new Error("BoatBoxProvider.create needs spec.size (a size class)");
    // Same key, same body → Boat returns the same sandbox; a re-creation needs a new key.
    const key = spec.replaces ? `${spec.boxId}:${spec.replaces}` : spec.boxId;
    const body = (t: MachineType) => ({
      from: this.opts.template,
      type: t,
      ttlSeconds: this.ttl,
      // No account secrets in a box users' agents run in; no command history kept at Boat.
      noEnv: true as const,
      monitoring: false as const,
    });
    let sandbox: BoatSandbox;
    try {
      sandbox = await this.api.create(body(type), key);
    } catch (error) {
      // Boat binds the key to the body: "reusing a key with a different body returns 409
      // idempotency_key_reused" (openapi.yaml `IdempotencyKey`). That means an earlier create
      // whose response was lost asked for another class: replay it with each other type under the
      // same key; the one that matches returns that same sandbox (no second machine, no start).
      if (!(error instanceof BoatApiError && error.code === "idempotency_key_reused"))
        throw unavailable(error);
      sandbox = await this.replayCreate(key, type, body);
    }
    const up = await this.waitUp(sandbox.id);
    await this.installToken(sandbox.id, spec.agentToken);
    return { externalId: sandbox.id, ...sizeOf(up) };
  }

  /**
   * Resume, at `spec.size` if set (Boat: "A running sandbox cannot change size. Stop it first,
   * then resume it with the new size"). Memory is not restored on resume; the workspace is. The
   * token in /etc/rift usually comes back too, but not always: an archived box Boat restores onto
   * another machine gets /etc from the template, without the token, and the agent's unit never
   * starts (OT-055, staging 2026-11-07: `ConditionPathExists=/etc/rift/box.env` unmet, every turn
   * `box_unhealthy` after 90 s). So a resume checks for it and installs it again when it's gone.
   */
  async start(box: BoxHandle, spec: BoxSpec): Promise<BoxStarted> {
    const type = this.typeFor(spec.size);
    // A stop is "snapshot, then archive": a resume with a type waits until it is `archived`.
    if (type) await this.waitArchived(box.externalId);
    try {
      await this.api.resume(box.externalId, this.ttl, type);
    } catch (error) {
      const code = error instanceof BoatApiError ? error.code : undefined;
      if (type && code && TYPE_REFUSED.includes(code))
        // Refused for the type alone, nothing changed: resume at the size it already has.
        await this.guard(() => this.api.resume(box.externalId, this.ttl), [409]);
      // Any other 409: already running or resuming (another process woke it), or still stopping
      // in a way Boat would not take back: then wait for the stop to finish and resume once.
      else if (!(error instanceof BoatApiError && error.status === 409)) throw unavailable(error);
      else if (await this.stillStopping(box.externalId)) {
        await this.waitArchived(box.externalId);
        await this.guard(() => this.api.resume(box.externalId, this.ttl, type), [409]);
      }
    }
    const up = sizeOf(await this.waitUp(box.externalId));
    if (await this.hasToken(box.externalId)) return up;
    try {
      // Checked again inside the box, just before the helper: a second process waking the same
      // box then neither reinstalls nor restarts the agent under the first one's turn.
      await this.installToken(box.externalId, spec.agentToken, INSTALL_TOKEN_IF_MISSING);
    } catch (error) {
      // Another process waking the same box installed it first: its helper removed the /tmp file
      // ours wrote, so ours failed, but the token is there.
      if (!(await this.hasToken(box.externalId))) throw error;
    }
    return { ...up, tokenReinstalled: true };
  }

  async stop(box: BoxHandle): Promise<void> {
    await this.guard(() => this.api.stop(box.externalId), [404]);
  }

  async destroy(box: BoxHandle): Promise<void> {
    await this.guard(() => this.api.delete(box.externalId), [404]);
  }

  async status(box: BoxHandle): Promise<BoxState> {
    const sandbox = await this.guard(() => this.api.get(box.externalId));
    return sandbox ? stateOf(sandbox.state) : "missing";
  }

  async endpoint(box: BoxHandle): Promise<BoxAccess> {
    // The agent listens on 127.0.0.1 only; `localhost: true` makes Boat relay the route to it.
    const hosted = new URL(
      await this.guard(() => this.api.host(box.externalId, this.opts.agentPort ?? 4900, true)),
    );
    // The route token goes as Boat's cookie on every request. As `?_token=` Boat answers 302 with
    // Set-Cookie, and fetch follows without the cookie into a 403 (spike 2026-10-18;
    // https://docs.boat.dev/hosting.md). Any other query parameters are kept as they are.
    const token = hosted.searchParams.get("_token");
    hosted.searchParams.delete("_token");
    const query = Object.fromEntries(hosted.searchParams);
    hosted.search = "";
    return {
      url: hosted.toString().replace(/\/$/, ""),
      workspaceRoot: this.opts.workspaceRoot ?? "/home/user/workspace",
      ...(Object.keys(query).length ? { query } : {}),
      ...(token ? { headers: { cookie: `_port_auth=${token}` } } : {}),
    };
  }

  async keepAlive(box: BoxHandle): Promise<void> {
    await this.guard(() => this.api.setTtl(box.externalId, this.ttl));
  }

  private async replayCreate(
    key: string,
    tried: MachineType,
    body: (t: MachineType) => Parameters<BoatApi["create"]>[0],
  ): Promise<BoatSandbox> {
    for (const t of ["small", "default", "large", "xlarge"] as const) {
      if (t === tried) continue;
      try {
        return await this.api.create(body(t), key);
      } catch (error) {
        if (!(error instanceof BoatApiError && error.code === "idempotency_key_reused"))
          throw unavailable(error);
      }
    }
    throw new BoxUnavailable("provider", "Boat refused the create's idempotency key");
  }

  /** The Boat type for a class; the deprecated fixed `machineType` wins when set. */
  private typeFor(size: BoxClass | undefined): MachineType | undefined {
    if (this.opts.machineType) return this.opts.machineType;
    if (!size) return undefined;
    return size === "large" ? (this.opts.largeType ?? "large") : CLASS_TYPES[size];
  }

  private async stillStopping(id: string): Promise<boolean> {
    const sandbox = await this.guard(() => this.api.get(id));
    return Boolean(sandbox && STOPPED.includes(sandbox.state));
  }

  private async waitArchived(id: string): Promise<void> {
    const deadline = Date.now() + (this.opts.readyTimeoutMs ?? 180_000);
    for (;;) {
      const sandbox = await this.guard(() => this.api.get(id));
      if (!sandbox || sandbox.state !== "archiving") return;
      if (Date.now() > deadline)
        throw new BoxUnavailable("unhealthy", "the Boat sandbox did not finish stopping");
      await this.sleep(1_000);
    }
  }

  private async waitUp(id: string): Promise<BoatSandbox> {
    const deadline = Date.now() + (this.opts.readyTimeoutMs ?? 180_000);
    for (;;) {
      const sandbox = await this.guard(() => this.api.get(id));
      if (!sandbox) throw new BoxUnavailable("provider", "the Boat sandbox disappeared");
      if (UP.includes(sandbox.state)) return sandbox;
      if (sandbox.state === "error" || sandbox.state === "cancelled")
        throw new BoxUnavailable("error", `the Boat sandbox is ${sandbox.state}`);
      if (Date.now() > deadline)
        throw new BoxUnavailable("unhealthy", "the Boat sandbox did not become ready");
      await this.sleep(Math.max(this.opts.pollMs ?? 500, 250));
    }
  }

  /**
   * Hands the box agent its secret: a file under /tmp (the only writable place besides
   * /home/user), moved by a root-owned helper into /etc/rift/box.env (0600 root), which the
   * agent's systemd unit reads. The command text holds no secret.
   */
  private async installToken(id: string, token: string, command = INSTALL_TOKEN): Promise<void> {
    await this.retryStarting(() =>
      this.api.writeFile(id, "/tmp/rift-box-token.env", `BOX_AGENT_TOKEN=${token}\n`),
    );
    const result = await this.retryStarting(() => this.api.command(id, command, 60));
    if (result.exitCode !== 0 || result.timedOut)
      throw new BoxUnavailable("provider", "could not install the box agent token");
  }

  /** Whether the agent's token file is in place (`test -f`, as `user`: /etc/rift is 0755). */
  private async hasToken(id: string): Promise<boolean> {
    const result = await this.retryStarting(() => this.api.command(id, HAS_TOKEN, 30));
    if (result.timedOut || result.exitCode === null)
      throw new BoxUnavailable("provider", "could not check the box agent token");
    return result.exitCode === 0;
  }

  /** Boat answers `409 sandbox_starting` / `sandbox_restoring` right after a start; retry. */
  private async retryStarting<T>(fn: () => Promise<T>): Promise<T> {
    for (let i = 0; ; i++) {
      try {
        return await this.guard(fn);
      } catch (error) {
        const cause = error instanceof BoxUnavailable ? error.cause : error;
        const code = cause instanceof BoatApiError ? cause.code : undefined;
        if (i >= 10 || (code !== "sandbox_starting" && code !== "sandbox_restoring")) throw error;
        await this.sleep(2_000);
      }
    }
  }

  /** Boat errors → BoxUnavailable; `ignore` lists statuses that mean "already done". */
  private async guard<T>(fn: () => Promise<T>, ignore: readonly number[] = []): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      if (error instanceof BoatApiError && ignore.includes(error.status)) return undefined as T;
      throw unavailable(error);
    }
  }
}

/** Boat errors → BoxUnavailable; anything else as it is. */
function unavailable(error: unknown): unknown {
  if (!(error instanceof BoatApiError)) return error;
  // 429 start/concurrency limits, 402 billing, 503 no ready machine: capacity, retry later.
  const reason = [402, 429, 503].includes(error.status) ? "capacity" : "provider";
  return new BoxUnavailable(reason, error.message, { cause: error });
}

/** The class a sandbox actually runs at, from its reported `type` (absent: unknown). */
function sizeOf(sandbox: BoatSandbox): BoxStarted {
  return sandbox.type ? { size: TYPE_CLASSES[sandbox.type] } : {};
}

function stateOf(state: SandboxState): BoxState {
  if (UP.includes(state)) return "running";
  if (STARTING.includes(state)) return "starting";
  if (STOPPED.includes(state)) return "stopped";
  return "error";
}
