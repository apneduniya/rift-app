import { randomBytes } from "node:crypto";
import { uuidv7 } from "@rift/core";
import {
  type BoxEndpoint,
  type BoxHandle,
  type BoxProvider,
  boxHeaders,
  boxHealthy,
  boxUrl,
} from "@rift/box-manager";
import {
  browserCheckPassed,
  browserTaskBoxGone,
  type ClaimedBrowserTask,
  claimBrowserTasks,
  type Database,
  finishBrowserTask,
  leaseBrowserTask,
  lostBrowserTasks,
  openBrowserCheck,
  type RenderedMessage,
  withSystem,
} from "@rift/db";
import {
  isPlatformId,
  PLATFORMS,
  type PortalItem,
  signTaskToken,
  type StartTask,
  type TaskError,
  type TaskStatus,
  TaskStatusSchema,
} from "@rift/vault";

/**
 * Agent-browser tasks (ADR-0018, ADR-0025): the worker claims a queued read, creates a browser VM
 * for it through the box provider interface (its own provider instance, smallest size), starts the
 * runner with a task token for exactly that login, follows it, and destroys the VM. No model is
 * involved: every message here is rendered by code. Flow E1: when the portal asks for a login
 * check, the parent who saved the login gets a link in their own chat; the School page shows
 * "needs a login check" and keeps its last data until the read finishes.
 */
export interface BrowserTaskDeps {
  db: Database;
  provider: BoxProvider;
  /** The vault service as the browser VM reaches it. */
  vaultUrl: string;
  /** Shared with the vault service (VAULT_TASK_KEY). */
  taskKey: string;
  /** The portal, for the check and School page links. */
  publicUrl: string;
  /** Development only: real origin → local fake portal (refused in production). */
  devOrigins?: Readonly<Record<string, string>>;
  /** How long the parent has for a login check. */
  checkTimeoutMs?: number;
  /** How long a VM has to come up. */
  bootTimeoutMs?: number;
  pollMs?: number;
  log?: (line: string) => void;
  fetch?: typeof fetch;
}

const LEASE_SECONDS = 120;
const CHECK_TIMEOUT_MS = 10 * 60_000;

const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;

/** Code-rendered messages (never a model's words). */
export const browserMessages = {
  check(task: ClaimedBrowserTask, kind: "singpass" | "code" | "captcha", link: string): string {
    const how =
      kind === "singpass"
        ? "Open this link, then approve the request in your Singpass app"
        : "Open this link and type the code the school sent to your phone";
    return `${task.label} wants a login check before Otie can read ${firstName(task.memberName)}'s work. ${how}:\n${link}\n\nOtie carries on once it's done. Until then the School page keeps the last data.`;
  },
  /** The sign-in check right after saving a login (purpose `verify`). */
  verified(task: ClaimedBrowserTask, link: string): string {
    return `Checked ${firstName(task.memberName)}'s ${task.label} login: it signs in. What Otie read is on the School page:\n${link}`;
  },
  verifyFailed(task: ClaimedBrowserTask, error: TaskError | "vm", vaultLink: string): string {
    return error === "login_failed"
      ? `The ${task.label} password you saved for ${firstName(task.memberName)} didn't sign in. Change it on the Vault page:\n${vaultLink}`
      : `Otie couldn't check ${firstName(task.memberName)}'s ${task.label} login just now. It's saved; the Vault page shows how the check went:\n${vaultLink}`;
  },
  done(task: ClaimedBrowserTask, items: readonly PortalItem[], link: string): string {
    const late = items.filter((i) => i.status === "late").length;
    const due = items.filter((i) => i.status === "due").length;
    const tests = items.filter((i) => i.kind === "test").length;
    const parts = [
      `${due} due`,
      ...(late > 0 ? [`${late} late`] : []),
      ...(tests > 0 ? [`${tests} test${tests === 1 ? "" : "s"}`] : []),
    ];
    return `Read ${firstName(task.memberName)}'s ${task.label}: ${parts.join(", ")}. It's on the School page:\n${link}`;
  },
  needsCheck(task: ClaimedBrowserTask): string {
    return `The login check for ${firstName(task.memberName)}'s ${task.label} wasn't done in time, so Otie didn't read it. The School page keeps the last data; ask me again when you're ready.`;
  },
  failed(task: ClaimedBrowserTask, error: TaskError | "no_reader" | "vm"): string {
    const why =
      error === "login_failed"
        ? " The saved password didn't work: a parent can replace it on the Vault page."
        : error === "vault_refused"
          ? " The Vault is paused or the login was removed."
          : error === "captcha"
            ? " The portal asked for a puzzle Otie can't do."
            : error === "no_reader"
              ? " Otie can't read this portal yet."
              : "";
    return `Otie couldn't read ${firstName(task.memberName)}'s ${task.label} this time.${why} The School page keeps the last data.`;
  },
};

const message = (text: string): RenderedMessage => ({ outboxId: uuidv7(), payload: { text } });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Runs one claimed task to its end. Never throws; always destroys the VM it made. */
export async function runBrowserTask(d: BrowserTaskDeps, task: ClaimedBrowserTask): Promise<void> {
  const log = d.log ?? (() => undefined);
  const f = d.fetch ?? fetch;
  const pollMs = d.pollMs ?? 2_000;
  const checkTimeoutMs = d.checkTimeoutMs ?? CHECK_TIMEOUT_MS;
  // The child's School page by member id (the page also takes its name key).
  const schoolLink = new URL(`/p/school/${task.memberId}`, d.publicUrl).toString();
  const vaultLink = new URL("/vault", d.publicUrl).toString();
  const verify = task.purpose === "verify";
  const failedText = (error: TaskError | "vm") =>
    verify
      ? browserMessages.verifyFailed(task, error, vaultLink)
      : browserMessages.failed(task, error);
  const finish = (
    state: "done" | "needs_check" | "failed",
    result: string,
    items: readonly PortalItem[],
    text: string,
  ) =>
    withSystem(d.db, (tx) =>
      finishBrowserTask(tx, {
        taskId: task.taskId,
        state,
        result,
        items: items.map((i) => ({ ...i })),
        message: message(text),
      }),
    );

  const platform = isPlatformId(task.platform) ? PLATFORMS[task.platform] : null;
  if (!platform?.reader) {
    await finish("failed", "no_reader", [], browserMessages.failed(task, "no_reader"));
    return;
  }

  let handle: BoxHandle | null = null;
  try {
    const agentToken = randomBytes(32).toString("hex");
    const created = await d.provider.create({ boxId: task.taskId, agentToken, size: "small" });
    handle = { boxId: task.taskId, externalId: created.externalId };
    await withSystem(d.db, (tx) =>
      leaseBrowserTask(tx, task.taskId, LEASE_SECONDS, created.externalId),
    );
    const access = await d.provider.endpoint(handle);
    const endpoint: BoxEndpoint = { boxId: task.taskId, token: agentToken, ...access };
    const bootUntil = Date.now() + (d.bootTimeoutMs ?? 90_000);
    let bootLease = Date.now();
    while (!(await boxHealthy(endpoint, 3_000, f))) {
      if (Date.now() > bootUntil) throw new Error("vm");
      // A slow boot must not outlive the lease (the sweep would call the task lost).
      if (Date.now() - bootLease > 30_000) {
        bootLease = Date.now();
        await withSystem(d.db, (tx) => leaseBrowserTask(tx, task.taskId, LEASE_SECONDS));
      }
      await sleep(500);
    }

    const start: StartTask = {
      taskId: task.taskId,
      itemId: task.itemId,
      reader: platform.reader.id,
      origin: task.origin,
      allowedOrigins: [...platform.allowedOrigins],
      ...(d.devOrigins && Object.keys(d.devOrigins).length > 0
        ? { originMap: { ...d.devOrigins } }
        : {}),
      vaultUrl: d.vaultUrl,
      taskToken: await signTaskToken(
        { taskId: task.taskId, itemId: task.itemId, origin: task.origin },
        d.taskKey,
      ),
      checkTimeoutMs,
    };
    const headers = { ...boxHeaders(endpoint), "content-type": "application/json" };
    const started = await f(boxUrl(endpoint, "/tasks"), {
      method: "POST",
      headers,
      body: JSON.stringify(start),
      signal: AbortSignal.timeout(15_000),
    });
    await started.body?.cancel();
    if (!started.ok) throw new Error("vm");

    const deadline = Date.now() + checkTimeoutMs + 5 * 60_000;
    let checked = false;
    let lastLease = 0; // renewed on the first poll
    for (;;) {
      if (Date.now() > deadline) throw new Error("vm");
      await sleep(pollMs);
      if (Date.now() - lastLease > 30_000) {
        lastLease = Date.now();
        const live = await withSystem(d.db, (tx) =>
          leaseBrowserTask(tx, task.taskId, LEASE_SECONDS),
        );
        if (!live) return; // ended elsewhere (lost lease): the VM still goes below
      }
      const r = await f(boxUrl(endpoint, `/tasks/${task.taskId}`), {
        headers,
        signal: AbortSignal.timeout(10_000),
      });
      if (!r.ok) {
        await r.body?.cancel();
        continue;
      }
      // Validated again here: it comes from a VM that loaded untrusted pages.
      const status: TaskStatus = TaskStatusSchema.parse(await r.json());
      if (status.state === "waiting_check" && !checked && status.check) {
        checked = true;
        const checkId = uuidv7();
        const link = new URL(`/vault/check/${checkId}`, d.publicUrl).toString();
        await withSystem(d.db, (tx) =>
          openBrowserCheck(tx, {
            taskId: task.taskId,
            checkId,
            kind: status.check?.kind ?? "singpass",
            ttlSeconds: Math.ceil(checkTimeoutMs / 1000),
            message: message(browserMessages.check(task, status.check?.kind ?? "singpass", link)),
          }),
        );
        log(JSON.stringify({ event: "browser_check_opened", kind: status.check.kind }));
      } else if (status.state === "running" && checked) {
        checked = false;
        await withSystem(d.db, (tx) => browserCheckPassed(tx, task.taskId));
      } else if (status.state === "done") {
        await finish(
          "done",
          "ok",
          status.items ?? [],
          verify
            ? browserMessages.verified(task, schoolLink)
            : browserMessages.done(task, status.items ?? [], schoolLink),
        );
        log(JSON.stringify({ event: "browser_done", items: status.items?.length ?? 0 }));
        return;
      } else if (status.state === "failed") {
        const error = status.error ?? "error";
        if (error === "check_timeout")
          await finish("needs_check", error, [], browserMessages.needsCheck(task));
        else await finish("failed", error, [], failedText(error));
        log(JSON.stringify({ event: "browser_failed", error }));
        return;
      }
    }
  } catch (error) {
    log(
      JSON.stringify({
        event: "browser_task_error",
        error: error instanceof Error ? error.message.slice(0, 40) : "unknown",
      }),
    );
    await finish("failed", "vm", [], failedText("vm")).catch(() => undefined);
  } finally {
    if (handle) {
      const h = handle;
      await d.provider
        .destroy(h)
        .then(() => withSystem(d.db, (tx) => browserTaskBoxGone(tx, task.taskId)))
        .catch(() => log(JSON.stringify({ event: "browser_vm_left", task: task.taskId })));
    }
  }
}

/**
 * The worker's browser loop: claims up to `concurrency` reads at a time and runs each detached,
 * and destroys VMs left by tasks that ended or lost their lease (a worker restart).
 */
export function startBrowserTasks(
  d: BrowserTaskDeps,
  opts: { concurrency?: number; everyMs?: number } = {},
): () => Promise<void> {
  const running = new Set<Promise<void>>();
  const limit = opts.concurrency ?? 2;
  const state = { stopped: false };
  const tick = async () => {
    const free = limit - running.size;
    if (free > 0) {
      const claimed = await withSystem(d.db, (tx) => claimBrowserTasks(tx, free, LEASE_SECONDS));
      for (const task of claimed) {
        const p = runBrowserTask(d, task).finally(() => running.delete(p));
        running.add(p);
      }
    }
    const lost = await withSystem(d.db, (tx) => lostBrowserTasks(tx, 10));
    for (const { taskId, boxRef } of lost)
      await d.provider
        .destroy({ boxId: taskId, externalId: boxRef })
        .then(() => withSystem(d.db, (tx) => browserTaskBoxGone(tx, taskId)))
        .catch(() => undefined);
  };
  const loop = async () => {
    while (!state.stopped) {
      await tick().catch((e: unknown) =>
        d.log?.(JSON.stringify({ event: "browser_sweep_error", error: String(e).slice(0, 80) })),
      );
      await sleep(opts.everyMs ?? 5_000);
    }
  };
  void loop();
  return async () => {
    state.stopped = true;
    await Promise.allSettled(running);
  };
}
