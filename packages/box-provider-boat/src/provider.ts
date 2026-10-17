import {
  type BoxAccess,
  type BoxHandle,
  type BoxProvider,
  type BoxSpec,
  type BoxState,
  BoxUnavailable,
} from "@rift/box-manager";
import {
  BoatApi,
  BoatApiError,
  type BoatApiOptions,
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
  machineType?: MachineType;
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
  sleep?: (ms: number) => Promise<void>;
}

const UP: readonly SandboxState[] = ["ready", "idle", "running"];
const STARTING: readonly SandboxState[] = ["init", "provisioning", "provisioned", "cloning"];
const STOPPED: readonly SandboxState[] = ["archiving", "archived"];
/** The template's root-owned helper that moves the token into the agent's EnvironmentFile. */
const INSTALL_TOKEN = "sudo /opt/rift/bin/rift-install-token /tmp/rift-box-token.env";

export class BoatBoxProvider implements BoxProvider {
  readonly driver = "boat";
  private readonly api: BoatApi;
  private readonly ttl: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly opts: BoatBoxProviderOptions) {
    if (!opts.template) throw new Error("BOAT_TEMPLATE is not set");
    this.api = new BoatApi(opts);
    this.ttl = opts.safetyTtlSeconds ?? 30 * 60;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  async create(spec: BoxSpec): Promise<{ externalId: string }> {
    const sandbox = await this.guard(() =>
      this.api.create(
        {
          from: this.opts.template,
          type: this.opts.machineType ?? "small",
          ttlSeconds: this.ttl,
          // No account secrets in a box users' agents run in; no command history kept at Boat.
          noEnv: true,
          monitoring: false,
        },
        // Same key, same body → Boat returns the same sandbox; a re-creation needs a new key.
        spec.replaces ? `${spec.boxId}:${spec.replaces}` : spec.boxId,
      ),
    );
    await this.waitUp(sandbox.id);
    await this.installToken(sandbox.id, spec.agentToken);
    return { externalId: sandbox.id };
  }

  async start(box: BoxHandle, _spec: BoxSpec): Promise<void> {
    // The token lives in /etc/rift (kept by Boat snapshots), so a resume needs nothing else.
    await this.guard(() => this.api.resume(box.externalId, this.ttl), [409]);
    await this.waitUp(box.externalId);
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
    const query = Object.fromEntries(hosted.searchParams);
    hosted.search = "";
    return {
      url: hosted.toString().replace(/\/$/, ""),
      workspaceRoot: this.opts.workspaceRoot ?? "/home/user/workspace",
      query,
    };
  }

  async keepAlive(box: BoxHandle): Promise<void> {
    await this.guard(() => this.api.setTtl(box.externalId, this.ttl));
  }

  private async waitUp(id: string): Promise<void> {
    const deadline = Date.now() + (this.opts.readyTimeoutMs ?? 180_000);
    for (;;) {
      const sandbox = await this.guard(() => this.api.get(id));
      if (!sandbox) throw new BoxUnavailable("provider", "the Boat sandbox disappeared");
      if (UP.includes(sandbox.state)) return;
      if (sandbox.state === "error" || sandbox.state === "cancelled")
        throw new BoxUnavailable("error", `the Boat sandbox is ${sandbox.state}`);
      if (Date.now() > deadline)
        throw new BoxUnavailable("unhealthy", "the Boat sandbox did not become ready");
      await this.sleep(1_000);
    }
  }

  /**
   * Hands the box agent its secret: a file under /tmp (the only writable place besides
   * /home/user), moved by a root-owned helper into /etc/rift/box.env (0600 root), which the
   * agent's systemd unit reads. The command text holds no secret.
   */
  private async installToken(id: string, token: string): Promise<void> {
    await this.retryStarting(() =>
      this.api.writeFile(id, "/tmp/rift-box-token.env", `BOX_AGENT_TOKEN=${token}\n`),
    );
    const result = await this.retryStarting(() => this.api.command(id, INSTALL_TOKEN, 60));
    if (result.exitCode !== 0 || result.timedOut)
      throw new BoxUnavailable("provider", "could not install the box agent token");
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
      if (error instanceof BoatApiError) {
        if (ignore.includes(error.status)) return undefined as T;
        // 429 start/concurrency limits, 402 billing, 503 no ready machine: capacity, retry later.
        const reason = [402, 429, 503].includes(error.status) ? "capacity" : "provider";
        throw new BoxUnavailable(reason, error.message, { cause: error });
      }
      throw error;
    }
  }
}

function stateOf(state: SandboxState): BoxState {
  if (UP.includes(state)) return "running";
  if (STARTING.includes(state)) return "starting";
  if (STOPPED.includes(state)) return "stopped";
  return "error";
}
