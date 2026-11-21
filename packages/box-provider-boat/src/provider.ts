import { randomBytes } from "node:crypto";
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
import { INSTALL_AGENT_SH } from "./install-agent.js";
import { INSTALL_UNITS_SH } from "./install-units.js";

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
  /**
   * Hosts the box's egress firewall must allow besides the provider hosts (`BOAT_EGRESS_HOSTS`:
   * the toolhost), as the template's /etc/rift/egress-hosts lists them. Used only to put that list
   * back when a restore lost it (OT-056); a host here that the template didn't have is added.
   */
  egressHosts?: readonly string[];
  /**
   * The template is the household box (`apps/box`): on create and start, check its system files
   * (agent unit, firewall, isolation, managed settings) and put back any that are missing
   * (OT-056, OT-059). Off for other templates, such as the browser VMs (`apps/browser`), which
   * have none of these files and would fail the check every time.
   */
  householdSystem?: boolean;
  /**
   * This release's box agent bundle (`apps/box`, pnpm deploy output as a .tgz) and its SHA-256
   * (ADR-0037). With `householdSystem`, a create or start installs it in place when the box's
   * agent is another version, so agent fixes reach existing households. Unset: no updates (dev,
   * tests, services that don't wake boxes).
   */
  agentBundle?: { data: Buffer; version: string } | undefined;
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
/**
 * The token is in place and the agent runs on it. The file alone isn't enough: the helper writes it
 * before restarting the agent, so a helper that failed or timed out after the write leaves a token
 * and no agent, and a retry must run the helper again (review bot on #111). On an ordinary resume
 * the agent may still be starting (it waits for the firewall and the network, and `RestartSec`
 * after a crash), so the check waits up to 20 s for `active` before saying no; otherwise every such
 * wake would restart the agent and log a false `box_token_reinstalled`. Household boxes only: other
 * templates, such as the browser VMs, run another unit, so they keep the file check (`HAS_TOKEN_FILE`;
 * review bot on #111).
 */
const HAS_TOKEN_FILE = "test -f /etc/rift/box.env";
const HAS_TOKEN =
  'test -f /etc/rift/box.env && timeout 20 sh -c "until systemctl is-active --quiet rift-box.service; do sleep 1; done"';
const TOKEN_LOCK = "/tmp/rift-token.lock";
/**
 * The token helper for one staging file, run under one lock in the box: with `ifMissing`, a token
 * already there is left alone and the file removed. Two processes creating or waking the same box
 * then can't both pass the check and both restart the agent (the second restart would kill the
 * first one's sign-in), and each has its own file, so neither removes the other's (review bot on
 * #111).
 */
const tokenCommand = (
  file: string,
  ifMissing: boolean,
  check: string,
  household: boolean,
): string =>
  // On a household box, also the units lock (shared): the helper restarts the agent, so it waits
  // out any agent installer mid-swap instead of starting a tree it is about to replace (review
  // bot on #115).
  `${household ? `flock -s ${UNITS_LOCK} ` : ""}flock ${TOKEN_LOCK} sh -c '${ifMissing ? `${check} && rm -f ${file} || ` : ""}sudo /opt/rift/bin/rift-install-token ${file}'`;
/** The template's system files a restore can lose (OT-056), all readable by `user`. */
const SYSTEM_FILES = [
  "/etc/systemd/system/rift-box.service",
  "/etc/systemd/system/rift-firewall.service",
  "/etc/rift/userctl.conf",
  "/etc/codex/config.toml",
  // Remote Control off (OT-059); its absence makes boxes repaired before it get it on next wake.
  "/etc/claude-code/managed-settings.json",
  // Removed first and written last by install-units.sh: a run that failed part-way leaves it out.
  "/etc/rift/units-installed",
];
/**
 * Where root keeps its own copies of the installers it runs. Each is uploaded to /tmp under a
 * random name, checked to still be `user`'s and not a link, copied here (root-only, 0700) and run
 * from here, never from /tmp, where a member's CLI could plant or rewrite a file at a fixed name
 * (review bot on #115).
 */
const ROOT_SCRIPTS = "/var/lib/rift-scripts";
const UNITS_LOCK = "/tmp/rift-install-units.lock";
const AGENT_FILE = "/tmp/rift-box-agent.tgz";
/** Root's copies of the two installers (see `ROOT_SCRIPTS`). */
const AGENT_SCRIPT = `${ROOT_SCRIPTS}/install-agent.sh`;
const UNITS_SCRIPT = `${ROOT_SCRIPTS}/install-units.sh`;
/**
 * Present while a process is updating the box's agent (ADR-0037), from its version check to the end
 * of its install. A process whose resume got Boat's 409 waits while it is fresh, so it isn't handed
 * an agent about to be stopped (review bot on #115). Older than 240 s it's stale (a process that
 * died mid-update) and ignored.
 */
const AGENT_UPDATING = "/tmp/rift-agent-updating";
/** The install command's exit when another updater had already installed this version. */
const ALREADY_CURRENT = 10;
/**
 * True while any process's update mark is fresh (under 4 minutes old). Each updater has its own
 * mark, `${AGENT_UPDATING}.<random>`, so one updater's failure never clears another's (review bot
 * on #115).
 */
const MARK_FRESH = `find /tmp -maxdepth 1 -name rift-agent-updating.\\* -mmin -4 | grep -q .`;
/** The installer leaves this when there was no token to start the new agent on; see `promoteAgent`. */
const AGENT_PENDING = "/opt/rift/box/VERSION.pending";
const AGENT_VERSION = "/opt/rift/box/VERSION";
/** The files API takes 5 MiB at most; base64 grows the bytes by a third. */
const AGENT_CHUNK = 3 * 1024 * 1024;
/** A host as the firewall's host list takes it; anything else never reaches a command line. */
export const EGRESS_HOST = /^[A-Za-z0-9.-]+$/;

/** One command, exit 0 when every system file is there and the host list has the extra hosts. */
function systemCheck(hosts: readonly string[]): string {
  for (const h of hosts) if (!EGRESS_HOST.test(h)) throw new Error(`bad egress host: ${h}`);
  return [
    ...SYSTEM_FILES.map((f) => `test -f ${f}`),
    "test -s /etc/rift/egress-hosts",
    // /etc/sudoers.d is 0750 root: `user` has passwordless sudo, as the token helper uses.
    "sudo -n test -f /etc/sudoers.d/rift-userctl",
    ...hosts.map((h) => `grep -qxF ${h} /etc/rift/egress-hosts`),
    AGENT_INTACT,
  ].join(" && ");
}

/**
 * The agent's tree is whole: /opt/rift/box is there and either proven or waiting for its token. An
 * update cut short after it stopped the agent fails this, and the repair runs `install-agent.sh
 * --recover` first, which puts the last proven agent back (review bot on #115). The check runs
 * under the units lock (shared), so no installer is part-way through when it passes; during an
 * upload the tree is untouched. Part of the check every wake already runs.
 */
const AGENT_INTACT =
  "{ [ -d /opt/rift/box ] && { [ ! -f /opt/rift/box/.unproven ] || [ -f /opt/rift/box/VERSION.pending ]; }; }";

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
    systemCheck(opts.egressHosts ?? []);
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
    // A template built before a system file existed (OT-059's managed settings) gets it here, not
    // only on its first wake. One `test` when the template has everything.
    const repaired = (await this.repairSystem(sandbox.id)) ? { systemRepaired: true as const } : {};
    // Two processes can create the same new box at once, such as the AI step's warm-up and Connect
    // on different portal instances (OT-110): Boat's idempotency key gives both one sandbox. As on
    // a resume, the token goes in only if it's missing, so the second neither fails on the first's
    // /tmp file nor restarts the agent under a sign-in already started (review bot on #111).
    // After the agent update: on a new box the installer can't restart an agent with no token, so
    // the token helper's restart starts the new one (ADR-0037 §4). A second creator finds the
    // version current, or installed and pending its token, under the units lock and leaves it
    // alone.
    const agent = await this.updateAgent(sandbox.id);
    // Two creators of one box (OT-110, or a lost box's replacement): one without a bundle (the
    // portal) must wait out the other's update before its token step restarts the agent mid-swap
    // and hands out a box the installer then restarts again (review bot on #115).
    // Unless this call updated it: a failed upload of ours says nothing about another creator's
    // update (review bot on #115).
    if (!("agentUpdated" in agent)) await this.awaitOthersUpdate(sandbox.id);
    let rolledBack = false;
    if (!(await this.hasToken(sandbox.id)))
      try {
        await this.installToken(sandbox.id, spec.agentToken, true);
      } catch (error) {
        if (await this.hasToken(sandbox.id)) {
          // Another creator installed it first.
        } else if (await this.rollBackPending(sandbox.id)) rolledBack = true;
        else throw error;
      }
    // The agent now runs on its token: the update counts once it listens (ADR-0037 §4).
    const settled = rolledBack
      ? { agentUpdateFailed: { to: this.opts.agentBundle?.version ?? "pending", step: "start" } }
      : await this.settleAgent(sandbox.id, agent);
    return { externalId: sandbox.id, ...sizeOf(up), ...repaired, ...settled };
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
    // Only a resume of our own may update the agent: when another process already woke the box
    // (409), someone may be using it (review bot on #115). A fallback resume of ours (a refused
    // size, or after the stop finished) still counts; only its own 409 doesn't.
    let resumedHere = true;
    const resumeOnce = async (t?: MachineType): Promise<void> => {
      try {
        await this.api.resume(box.externalId, this.ttl, t);
      } catch (error) {
        if (!(error instanceof BoatApiError && error.status === 409)) throw unavailable(error);
        resumedHere = false;
      }
    };
    try {
      await this.api.resume(box.externalId, this.ttl, type);
    } catch (error) {
      const code = error instanceof BoatApiError ? error.code : undefined;
      if (type && code && TYPE_REFUSED.includes(code))
        // Refused for the type alone, nothing changed: resume at the size it already has.
        await resumeOnce();
      // Any other 409: already running or resuming (another process woke it), or still stopping
      // in a way Boat would not take back: then wait for the stop to finish and resume once.
      else if (!(error instanceof BoatApiError && error.status === 409)) throw unavailable(error);
      else if (await this.stillStopping(box.externalId)) {
        await this.waitArchived(box.externalId);
        await resumeOnce(type);
      } else resumedHere = false;
    }
    const up = sizeOf(await this.waitUp(box.externalId));
    // Before the token: the token's helper restarts the agent, which needs its unit (OT-056).
    const repaired = (await this.repairSystem(box.externalId))
      ? { systemRepaired: true as const }
      : {};
    // Before anyone is handed the box (ADR-0037); the installer also waits for the agent to be idle.
    // Someone else's wake: wait out an update they're running, never start one.
    const agent = resumedHere ? await this.updateAgent(box.externalId) : {};
    if (!resumedHere) await this.awaitOthersUpdate(box.externalId);
    if (await this.hasToken(box.externalId))
      return { ...up, ...repaired, ...(await this.settleAgent(box.externalId, agent)) };
    let rolledBack = false;
    try {
      // Checked again inside the box, just before the helper: a second process waking the same
      // box then neither reinstalls nor restarts the agent under the first one's turn.
      await this.installToken(box.externalId, spec.agentToken, true);
    } catch (error) {
      // Another process waking the same box installed it first: its helper removed the /tmp file
      // ours wrote, so ours failed, but the token is there.
      if (await this.hasToken(box.externalId)) {
        // Fine.
      } else if (await this.rollBackPending(box.externalId)) rolledBack = true;
      else throw error;
    }
    const settled = rolledBack
      ? { agentUpdateFailed: { to: this.opts.agentBundle?.version ?? "pending", step: "start" } }
      : await this.settleAgent(box.externalId, agent);
    return { ...up, ...repaired, ...settled, tokenReinstalled: true };
  }

  /**
   * Uploads an installer under a random /tmp name and returns the shell that copies it, as root,
   * to `dest` once it is still `user`'s own regular file. Run inside the units lock, before the
   * root copy is used.
   */
  private async stageScript(
    id: string,
    dest: string,
    content: string,
  ): Promise<{ cmd: string; tmp: string }> {
    const tmp = `/tmp/rift-${dest.slice(ROOT_SCRIPTS.length + 1, -3)}-${randomBytes(6).toString("hex")}.sh`;
    await this.retryStarting(() => this.api.writeFile(id, tmp, content));
    return {
      cmd: `{ test -O ${tmp} && test ! -L ${tmp} && sudo install -D -o root -g root -m 700 ${tmp} ${dest} && rm -f ${tmp}; }`,
      tmp,
    };
  }

  /**
   * Puts back the template's system files when a restore lost them (OT-056, staging 2026-11-08:
   * Boat brought boxes back on a new base image without rift-box.service, the firewall units,
   * /etc/rift/egress-hosts, userctl.conf and Codex's config, so the agent never started and the
   * egress firewall was off). One `test` when all is there; otherwise the installer from the
   * template's bootstrap, run under a lock with the check repeated inside it, so a second process
   * waking the same box doesn't restart the agent again. A failed run fails the wake. Whether it
   * repaired anything.
   */
  private async repairSystem(id: string): Promise<boolean> {
    if (!this.opts.householdSystem) return false;
    const ok = systemCheck(this.opts.egressHosts ?? []);
    // Under the lock too (shared): a check that passes then means no installer is part-way
    // through, so a second waker neither starts a turn on a half-repaired box nor has its agent
    // restarted under it.
    const check = `flock -s ${UNITS_LOCK} sh -c '${ok}'`;
    const first = await this.retryStarting(() => this.api.command(id, check, 60));
    if (first.exitCode === 0 && !first.timedOut) return false;
    const units = await this.stageScript(id, UNITS_SCRIPT, INSTALL_UNITS_SH);
    const agent = await this.stageScript(id, AGENT_SCRIPT, INSTALL_AGENT_SH);
    const hosts = (this.opts.egressHosts ?? []).join(" ");
    // An interrupted agent update first (a no-op when the tree is whole), then the system files.
    // Another waker repaired it first: this call's staged files are removed, never left in /tmp.
    const run = `flock ${UNITS_LOCK} sh -c '${ok} && rm -f ${units.tmp} ${agent.tmp} || { ${units.cmd} && ${agent.cmd} && { sudo bash ${AGENT_SCRIPT} --recover ${hosts}; sudo bash ${UNITS_SCRIPT} ${hosts}; }; }'`;
    // Exit 0 also when another waker's installer finished first: the check inside the lock passed.
    // Anything else is our installer failing or running out of time: the wake fails, and the
    // marker it writes last is missing, so the next start runs it again.
    const result = await this.retryStarting(() => this.api.command(id, run.trim(), 180));
    if (result.exitCode === 0 && !result.timedOut) return true;
    throw new BoxUnavailable("provider", "could not put back the box's system files");
  }

  /**
   * ADR-0037: brings the box agent to this release's bundle when it's another version. One check
   * under the units lock when it already is. Otherwise the bundle goes to /tmp in parts and the
   * installer runs as root under the lock (the check repeated inside it, so a second waker doesn't
   * install twice): hash-checked, swapped in, rolled back on failure. Never throws: a failed update
   * is reported and the box keeps its previous agent, as before this ADR.
   */
  private async updateAgent(
    id: string,
  ): Promise<
    | { agentUpdated: { to: string } }
    | { agentUpdateFailed: { to: string; step: string } }
    | Record<string, never>
  > {
    const bundle = this.opts.agentBundle;
    if (!bundle || !this.opts.householdSystem) return {};
    const to = bundle.version;
    if (!/^[0-9a-f]{64}$/.test(to)) return { agentUpdateFailed: { to, step: "version" } };
    // Current, or installed and waiting for its token (another creator's install: running it
    // again would restart the agent that creator just started; review bot on #115).
    const same = `{ test "$(cat ${AGENT_VERSION} 2>/dev/null)" = ${to} || test "$(cat ${AGENT_PENDING} 2>/dev/null)" = ${to}; }`;
    let step = "check";
    const mark = `${AGENT_UPDATING}.${randomBytes(6).toString("hex")}`;
    try {
      // Different: mark the update as under way before anything else, for other wakers.
      const check = await this.retryStarting(() =>
        this.api.command(
          id,
          `flock -s ${UNITS_LOCK} sh -c '${same} || { touch ${mark}; exit 1; }'`,
          60,
        ),
      );
      if (check.exitCode === 0 && !check.timedOut) return {};
      step = "upload";
      // This call's own paths: two creators upload at once, and one's `rm` mustn't take the
      // other's parts (review bot on #115).
      const tgz = `${AGENT_FILE.replace(/\.tgz$/, "")}-${randomBytes(6).toString("hex")}.tgz`;
      const parts: string[] = [];
      for (let i = 0; i * AGENT_CHUNK < bundle.data.length; i++) {
        const part = `${tgz}.part${i}`;
        const chunk = bundle.data.subarray(i * AGENT_CHUNK, (i + 1) * AGENT_CHUNK);
        await this.retryStarting(() =>
          this.api.writeFile(id, part, chunk.toString("base64"), "base64"),
        );
        parts.push(part);
      }
      const staged = await this.stageScript(id, AGENT_SCRIPT, INSTALL_AGENT_SH);
      step = "install";
      const hosts = (this.opts.egressHosts ?? []).join(" ");
      const install = `${staged.cmd} && cat ${parts.join(" ")} > ${tgz} && rm -f ${parts.join(" ")} && sudo bash ${AGENT_SCRIPT} ${tgz} ${to} ${hosts}`;
      // A failed install recovers inside the same lock, before the mark goes: a waiter must never
      // get the lock while the tree is half-swapped (review bot on #115).
      const recover = `sudo bash ${AGENT_SCRIPT} --recover${hosts ? ` ${hosts}` : ""}`;
      // Another updater got there first: this call's parts and staged script are removed, not left
      // in /tmp (review bot on #115).
      const run = `flock ${UNITS_LOCK} sh -c 'if ${same}; then rm -f ${parts.join(" ")} ${staged.tmp} ${mark}; exit ${ALREADY_CURRENT}; fi; { ${install.trim()}; } || { rc=$?; ${recover}; rm -f ${mark}; exit $rc; }; rm -f ${mark}'`;
      const result = await this.retryStarting(() => this.api.command(id, run, 180));
      if (result.exitCode === 0 && !result.timedOut) return { agentUpdated: { to } };
      // Another updater installed it first: nothing of ours to report (review bot on #115).
      if (result.exitCode === ALREADY_CURRENT && !result.timedOut) return {};
    } catch {
      // A failed upload never reached the install command that removes the mark: remove it here,
      // so another waker doesn't wait two minutes for an update that isn't running (review bot).
      if (step !== "install") {
        // A lost answer to the check may still have touched our mark: remove it, or this call
        // would wait minutes on its own mark (review bot on #115). `rm -f` of none is harmless.
        await this.clearUpdating(id, mark);
        return { agentUpdateFailed: { to, step } };
      }
    }
    // The install failed, timed out or not, or its call failed (a killed installer, a full disk,
    // a lost response): the installer may still be running, or have stopped the agent part-way.
    // Wait for the lock (out the installer), recover a half-done update, then clear the mark;
    // `--recover` does nothing when the tree is whole. If that can't be done, the wake fails
    // rather than go on to a token step that could restart the agent mid-swap (review bot on #115).
    await this.mustRecover(id, mark);
    return { agentUpdateFailed: { to, step } };
  }

  /** Recovers a possibly half-done update under the lock; fails the wake when it can't. */
  private async mustRecover(id: string, mark?: string): Promise<void> {
    const hosts = (this.opts.egressHosts ?? []).join(" ");
    const result = await this.stageScript(id, AGENT_SCRIPT, INSTALL_AGENT_SH)
      .then((staged) =>
        this.retryStarting(() =>
          this.api.command(
            id,
            `flock ${UNITS_LOCK} sh -c '${staged.cmd} && sudo bash ${AGENT_SCRIPT} --recover${hosts ? ` ${hosts}` : ""}${mark ? ` && rm -f ${mark}` : ""}'`,
            180,
          ),
        ),
      )
      .catch(() => null);
    if (!result || result.exitCode !== 0 || result.timedOut)
      throw new BoxUnavailable("provider", "could not recover an interrupted box agent update");
  }

  /** Waits out any installer (another updater's may be mid-swap), then removes this call's mark. */
  private async clearUpdating(id: string, mark: string): Promise<void> {
    await this.api.command(id, `flock -s ${UNITS_LOCK} rm -f ${mark}`, 180).catch(() => {});
  }

  /**
   * After a wake whose resume got Boat's 409: if another process is updating the agent, wait (up
   * to two minutes) for it to finish before this box is handed out, so a turn never lands while
   * the installer has the agent stopped (review bot on #115). Also waits up to 10 s while the
   * version differs, for the other process to get as far as marking its update. Never fails.
   */
  private async awaitOthersUpdate(id: string): Promise<void> {
    if (!this.opts.householdSystem) return;
    const fresh = MARK_FRESH;
    // Without a bundle (the portal), there's no version to compare: wait on the mark alone. It
    // must still wait, or its token step could restart the agent mid-swap (review bot on #115).
    const bundle = this.opts.agentBundle;
    // A fresh mark always means wait, whatever version this process has (during a deploy the
    // updater can be on a newer bundle; review bot on #115). The version only decides the 10 s
    // grace for an updater that hasn't marked yet.
    const pending =
      bundle && /^[0-9a-f]{64}$/.test(bundle.version)
        ? `{ ${fresh} || { ! test "$(cat ${AGENT_VERSION} 2>/dev/null)" = ${bundle.version} && [ $i -lt 10 ]; }; }`
        : fresh;
    // A mark still fresh after the loop (the other process is still uploading, with no lock held)
    // fails the command, so this falls through to the lock wait and the throw below (review bot).
    // Once no update is under way, the tree must be whole: an updater that died mid-swap leaves
    // it broken with nobody to recover it, so exit 3 and recover it here (review bot on #115).
    const settled = `if ${fresh}; then exit 1; fi; flock -s ${UNITS_LOCK} sh -c "${AGENT_INTACT}" || exit 3`;
    const wait = `i=0; while [ $i -lt 120 ] && ${pending}; do sleep 1; i=$((i+1)); done; ${settled}`;
    const result = await this.retryStarting(() =>
      this.api.command(id, `sh -c '${wait}'`, 150),
    ).catch(() => null);
    if (result && !result.timedOut && result.exitCode === 3) return this.mustRecover(id);
    if (result && result.exitCode === 0 && !result.timedOut) return;
    // The wait ran out with the other update still holding the lock: wait on the lock alone once
    // more (an installer's whole budget), and fail the wake rather than hand out a box whose agent
    // may be stopped mid-swap (review bot on #115).
    const again = await this.retryStarting(() =>
      this.api.command(
        id,
        `sh -c 'i=0; while [ $i -lt 120 ] && ${fresh}; do sleep 1; i=$((i+1)); done; ${settled}'`,
        180,
      ),
    ).catch(() => null);
    if (again && !again.timedOut && again.exitCode === 3) return this.mustRecover(id);
    if (!again || again.exitCode !== 0 || again.timedOut)
      throw new BoxUnavailable("provider", "another process is still updating the box agent");
  }

  /**
   * Once the token step has started the new agent, the installer's `--promote` checks it listens
   * and records its version, or puts the previous agent back (ADR-0037 §4). The installer couldn't
   * prove an agent it had no token to start, so it left VERSION.pending; `is-active` alone passes
   * for a crash-looping agent (review bot on #115). Returns false when the agent was rolled back.
   */
  private async promoteAgent(id: string): Promise<boolean> {
    // Nothing pending (almost every wake): one `test`, no upload. A check that can't run claims
    // nothing either way.
    const pending = await this.retryStarting(() =>
      this.api.command(id, `test -f ${AGENT_PENDING}`, 30),
    ).catch(() => null);
    if (!pending || pending.exitCode !== 0 || pending.timedOut) return true;
    const hosts = (this.opts.egressHosts ?? []).join(" ");
    const result = await this.stageScript(id, AGENT_SCRIPT, INSTALL_AGENT_SH)
      .then((staged) =>
        this.retryStarting(() =>
          this.api.command(
            id,
            `flock ${UNITS_LOCK} sh -c 'test ! -f ${AGENT_PENDING} && rm -f ${staged.tmp} || { ${staged.cmd} && sudo bash ${AGENT_SCRIPT} --promote${hosts ? ` ${hosts}` : ""}; }'`,
            90,
          ),
        ),
      )
      .catch(() => null);
    if (result && !result.timedOut) return result.exitCode === 0;
    // Timed out or lost: `--promote` may still be rolling back. Wait for the lock, then the tree
    // must be settled (nothing pending, whole) or the wake fails rather than hand out an agent a
    // rollback is about to restart (review bot on #115).
    const settled = await this.retryStarting(() =>
      this.api.command(
        id,
        `flock -s ${UNITS_LOCK} sh -c 'test ! -f ${AGENT_PENDING} && ${AGENT_INTACT}'`,
        180,
      ),
    ).catch(() => null);
    if (!settled || settled.exitCode !== 0 || settled.timedOut)
      throw new BoxUnavailable("provider", "could not settle the box agent update");
    return false;
  }

  /**
   * The token step failed and the agent isn't running. If that agent is a pending install (a new
   * bundle that never started), `--promote` finds it not listening and puts the previous agent
   * back; then the old agent may well run on the token. Without this, `VERSION.pending` would
   * count as current on every later wake and the box would stay down (review bot on #115).
   * True when the previous agent now runs.
   */
  private async rollBackPending(id: string): Promise<boolean> {
    if (!this.opts.householdSystem) return false;
    const pending = await this.retryStarting(() =>
      this.api.command(id, `test -f ${AGENT_PENDING}`, 30),
    ).catch(() => null);
    if (!pending || pending.exitCode !== 0 || pending.timedOut) return false;
    await this.promoteAgent(id).catch(() => false);
    return this.hasToken(id);
  }

  /**
   * The agent result once the token step is done. `--promote` runs on every household wake, not
   * only after our own install: a process that died after a tokenless install leaves
   * VERSION.pending, and the next waker's token helper starts that unproven agent (review bot on
   * #115). It's one `test` when nothing is pending. A rollback is a failed update.
   */
  private async settleAgent<T extends object>(
    id: string,
    agent: T,
  ): Promise<T | { agentUpdateFailed: { to: string; step: string } }> {
    // Any household wake, bundle or not: `--promote` is the provider's own code, and a portal wake
    // that starts a pending agent must prove it too (review bot on #115).
    if (!this.opts.householdSystem) return agent;
    if (await this.promoteAgent(id)) return agent;
    return {
      agentUpdateFailed: { to: this.opts.agentBundle?.version ?? "pending", step: "start" },
    };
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
  private async installToken(id: string, token: string, ifMissing = false): Promise<void> {
    const file = `/tmp/rift-box-token-${randomBytes(6).toString("hex")}.env`;
    await this.retryStarting(() => this.api.writeFile(id, file, `BOX_AGENT_TOKEN=${token}\n`));
    const result = await this.retryStarting(() =>
      this.api.command(
        id,
        tokenCommand(file, ifMissing, this.tokenCheck, this.opts.householdSystem === true),
        // An installer may hold the units lock for up to its own 180 s.
        this.opts.householdSystem ? 240 : 60,
      ),
    );
    if (result.exitCode !== 0 || result.timedOut)
      throw new BoxUnavailable("provider", "could not install the box agent token");
  }

  /** The household box checks its agent runs too; other templates only the token file. */
  private get tokenCheck(): string {
    return this.opts.householdSystem ? HAS_TOKEN : HAS_TOKEN_FILE;
  }

  /** Whether the agent's token is in place and the agent runs (as `user`: /etc/rift is 0755). */
  private async hasToken(id: string): Promise<boolean> {
    const result = await this.retryStarting(() => this.api.command(id, this.tokenCheck, 30));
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
