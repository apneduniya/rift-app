import { randomBytes } from "node:crypto";
import { dueText, uuidv7 } from "@rift/core";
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
  browserTaskKnown,
  browserVmStarted,
  browserVmStopped,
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
  verified(task: ClaimedBrowserTask): string {
    return `Checked ${firstName(task.memberName)}'s ${task.label} login: it signs in. Otie asks you before it reads anything with it.`;
  },
  verifyFailed(task: ClaimedBrowserTask, error: TaskError | "vm", vaultLink: string): string {
    return error === "login_failed"
      ? `The ${task.label} password you saved for ${firstName(task.memberName)} didn't sign in. Change it on the Vault page:\n${vaultLink}`
      : `Otie couldn't check ${firstName(task.memberName)}'s ${task.label} login just now. It's saved; the Vault page shows how the check went:\n${vaultLink}`;
  },
  /**
   * What a read found (live run 2, scenario 10): counts, then the late, due and test items with
   * their due dates in the asker's time zone and what's new since the last read, then the page
   * link. Built only from the schema-checked items' fields, never page text; titles are cleaned
   * (no line breaks or links, 80 characters). Nothing is "new" on a first read.
   */
  done(
    task: ClaimedBrowserTask,
    items: readonly PortalItem[],
    link: string,
    known: PortalKnown,
    now: Date,
  ): string {
    const isNew = (i: PortalItem) => known.readBefore && !known.externalIds.includes(i.externalId);
    const late = items.filter((i) => i.status === "late");
    const due = items.filter((i) => i.status === "due" && i.kind !== "test");
    const tests = items.filter((i) => i.kind === "test" && i.status !== "done");
    const grades = items.filter((i) => i.kind === "grade" && i.grade);
    const fresh = items.filter(isNew).length;
    const parts = [
      `${due.length} due`,
      ...(late.length > 0 ? [`${late.length} late`] : []),
      ...(tests.length > 0 ? [`${tests.length} test${tests.length === 1 ? "" : "s"}`] : []),
      ...(known.readBefore ? [`${fresh} new since the last read`] : []),
    ];
    const line = (i: PortalItem, label: string) => {
      const when = i.dueAt ? dueText(new Date(i.dueAt), false, known.timeZone, now) : "";
      const subject = i.subject ? ` (${cleanText(i.subject, 30)})` : "";
      const grade = i.kind === "grade" && i.grade ? `: ${cleanText(i.grade, 20)}` : "";
      return `• ${label}: ${cleanText(i.title, 80)}${subject}${grade}${when ? `, ${when}` : ""}${isNew(i) ? " (new)" : ""}`;
    };
    const lines = [
      ...late.toSorted(byDue).map((i) => line(i, "Late")),
      ...due.toSorted(byDue).map((i) => line(i, "Due")),
      ...tests.toSorted(byDue).map((i) => line(i, "Test")),
      ...grades.filter(isNew).map((i) => line(i, "Grade")),
    ];
    const shown = lines.slice(0, SUMMARY_ITEMS);
    const more = lines.length - shown.length;
    const list =
      shown.length > 0 ? `\n${shown.join("\n")}${more > 0 ? `\n+${more} more` : ""}` : "";
    return `Read ${firstName(task.memberName)}'s ${task.label}: ${parts.join(", ")}.${list}\n\nIt's all on the School page:\n${link}`;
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

const message = (text: string, untrusted = false): RenderedMessage => ({
  outboxId: uuidv7(),
  payload: untrusted ? { text, untrusted: "school portal" } : { text },
});

/** Soonest due first; undated last. */
const byDue = (a: PortalItem, b: PortalItem) =>
  (a.dueAt ?? "9999").localeCompare(b.dueAt ?? "9999");

/** At most this many items are listed in a read's summary; the page has the rest. */
const SUMMARY_ITEMS = 8;

/** What the last read had, for "new", and the asker's time zone (`browserTaskKnown`). */
export interface PortalKnown {
  readBefore: boolean;
  externalIds: readonly string[];
  timeZone: string;
}

/**
 * A field from a portal item for a chat message: one line, no links (a page could plant one),
 * at most `max` characters.
 */
export function cleanText(text: string, max: number): string {
  const one = text
    // eslint-disable-next-line no-control-regex -- control characters are what this removes
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ")
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S*/gi, "[link]")
    .replace(/\bwww\.\S+/gi, "[link]")
    .replace(/\s+/g, " ")
    .trim();
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What one read needs from its batch: the messages and the finish, by code. */
function taskOps(d: BrowserTaskDeps, task: ClaimedBrowserTask) {
  // The child's School page by member id (the page also takes its name key).
  const schoolLink = new URL(`/p/school/${task.memberId}`, d.publicUrl).toString();
  const vaultLink = new URL("/vault", d.publicUrl).toString();
  const verify = task.purpose === "verify";
  const failedText = (error: TaskError | "vm" | "no_reader") =>
    verify && error !== "no_reader"
      ? browserMessages.verifyFailed(task, error, vaultLink)
      : browserMessages.failed(task, error);
  const finish = (
    state: "done" | "needs_check" | "failed",
    result: string,
    items: readonly PortalItem[],
    text: string,
    untrusted = false,
  ) =>
    withSystem(d.db, (tx) =>
      finishBrowserTask(tx, {
        taskId: task.taskId,
        state,
        result,
        items: items.map((i) => ({ ...i })),
        message: message(text, untrusted),
      }),
    );
  /** The read's summary, against the last snapshot (read before this read is stored). */
  const doneText = async (items: readonly PortalItem[]) => {
    const known = (await withSystem(d.db, (tx) => browserTaskKnown(tx, task.taskId))) ?? {
      readBefore: false,
      externalIds: [],
      timeZone: "Asia/Singapore",
    };
    return browserMessages.done(task, items, schoolLink, known, new Date());
  };
  return { schoolLink, verify, failedText, finish, doneText };
}

/** Runs one claimed read on its own (a batch of one). */
export async function runBrowserTask(d: BrowserTaskDeps, task: ClaimedBrowserTask): Promise<void> {
  await runBrowserBatch(d, [task]);
}

/**
 * Runs one family's claimed reads of one portal origin in one browser VM, one after another
 * (ADR-0025): one VM start for all of them, which is what Boat's daily start limit counts. Each read has its own task
 * token, browser and redactor in the runner. Never throws; always destroys the VM it made, and
 * records its start and stop for the fleet's start limit and cost cap.
 */
export async function runBrowserBatch(
  d: BrowserTaskDeps,
  tasks: readonly ClaimedBrowserTask[],
): Promise<void> {
  const log = d.log ?? (() => undefined);
  const f = d.fetch ?? fetch;
  const pollMs = d.pollMs ?? 2_000;
  const checkTimeoutMs = d.checkTimeoutMs ?? CHECK_TIMEOUT_MS;
  const readable: ClaimedBrowserTask[] = [];
  for (const task of tasks) {
    const platform = isPlatformId(task.platform) ? PLATFORMS[task.platform] : null;
    if (platform?.reader) readable.push(task);
    else {
      const ops = taskOps(d, task);
      await ops.finish("failed", "no_reader", [], ops.failedText("no_reader"));
    }
  }
  const lead = readable[0];
  if (!lead) return;
  const pending = new Set(readable.map((t) => t.taskId));
  const renewAll = (boxRef: string | null = null) =>
    withSystem(d.db, async (tx) => {
      for (const id of pending) await leaseBrowserTask(tx, id, LEASE_SECONDS, boxRef);
    });

  let handle: BoxHandle | null = null;
  let vmStart: string | null = null;
  try {
    const agentToken = randomBytes(32).toString("hex");
    const bootStart = Date.now();
    const created = await d.provider.create({ boxId: lead.taskId, agentToken, size: "small" });
    handle = { boxId: lead.taskId, externalId: created.externalId };
    vmStart = await withSystem(d.db, (tx) =>
      browserVmStarted(tx, lead.householdId, readable.length),
    );
    await renewAll(created.externalId);
    const access = await d.provider.endpoint(handle);
    const endpoint: BoxEndpoint = { boxId: lead.taskId, token: agentToken, ...access };
    const bootUntil = Date.now() + (d.bootTimeoutMs ?? 90_000);
    let bootLease = Date.now();
    while (!(await boxHealthy(endpoint, 3_000, f))) {
      if (Date.now() > bootUntil) throw new Error("vm");
      // A slow boot must not outlive the leases (the sweep would call the reads lost).
      if (Date.now() - bootLease > 30_000) {
        bootLease = Date.now();
        await renewAll();
      }
      await sleep(500);
    }
    // VM start time, create to the runner's first healthy answer (ADR-0025 cost and latency).
    log(
      JSON.stringify({
        event: "browser_vm_up",
        ms: Date.now() - bootStart,
        reads: readable.length,
      }),
    );
    const headers = { ...boxHeaders(endpoint), "content-type": "application/json" };

    for (const task of readable) {
      const ops = taskOps(d, task);
      const platform = PLATFORMS[task.platform as keyof typeof PLATFORMS];
      const start: StartTask = {
        taskId: task.taskId,
        itemId: task.itemId,
        reader: platform.reader?.id ?? "mims_sls",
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
        ...(ops.verify ? { verifyOnly: true } : {}),
      };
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
          await renewAll();
          if (!live) break; // ended elsewhere (lost lease): on to the next read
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
          const kind = status.check.kind;
          await withSystem(d.db, (tx) =>
            openBrowserCheck(tx, {
              taskId: task.taskId,
              checkId,
              kind,
              ttlSeconds: Math.ceil(checkTimeoutMs / 1000),
              message: message(browserMessages.check(task, kind, link)),
            }),
          );
          log(JSON.stringify({ event: "browser_check_opened", kind }));
        } else if (status.state === "running" && checked) {
          checked = false;
          await withSystem(d.db, (tx) => browserCheckPassed(tx, task.taskId));
        } else if (status.state === "done") {
          // A sign-in check reads nothing, whatever a VM says.
          const items = ops.verify ? [] : (status.items ?? []);
          await ops.finish(
            "done",
            "ok",
            items,
            ops.verify ? browserMessages.verified(task) : await ops.doneText(items),
            // Built from portal items: later turns see it fenced as untrusted.
            !ops.verify,
          );
          log(JSON.stringify({ event: "browser_done", items: status.items?.length ?? 0 }));
          break;
        } else if (status.state === "failed") {
          const error = status.error ?? "error";
          if (error === "check_timeout")
            await ops.finish("needs_check", error, [], browserMessages.needsCheck(task));
          else await ops.finish("failed", error, [], ops.failedText(error));
          log(JSON.stringify({ event: "browser_failed", error }));
          break;
        }
      }
      pending.delete(task.taskId);
    }
  } catch (error) {
    log(
      JSON.stringify({
        event: "browser_task_error",
        error: error instanceof Error ? error.message.slice(0, 40) : "unknown",
      }),
    );
    for (const task of readable.filter((t) => pending.has(t.taskId))) {
      const ops = taskOps(d, task);
      await ops.finish("failed", "vm", [], ops.failedText("vm")).catch(() => undefined);
    }
  } finally {
    if (handle) {
      const h = handle;
      await d.provider
        .destroy(h)
        .then(() =>
          withSystem(d.db, async (tx) => {
            for (const t of readable) await browserTaskBoxGone(tx, t.taskId);
          }),
        )
        .catch(() => log(JSON.stringify({ event: "browser_vm_left", task: lead.taskId })));
    }
    const started = vmStart;
    if (started)
      await withSystem(d.db, (tx) => browserVmStopped(tx, started)).catch(() => undefined);
  }
}

/**
 * One VM per family and portal origin (ADR-0025): a hostile page can only ever reach reads of its
 * own site, and never another family's.
 */
export function batchesOf(tasks: readonly ClaimedBrowserTask[]): ClaimedBrowserTask[][] {
  const batches = new Map<string, ClaimedBrowserTask[]>();
  for (const task of tasks) {
    const key = `${task.householdId} ${task.origin}`;
    batches.set(key, [...(batches.get(key) ?? []), task]);
  }
  return [...batches.values()];
}

/**
 * The worker's browser loop: claims the queued reads of up to `concurrency` families at a time
 * and runs each family's reads detached in one VM, and destroys VMs left by tasks that ended or
 * lost their lease (a worker restart).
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
      for (const batch of batchesOf(claimed)) {
        const p = runBrowserBatch(d, batch).finally(() => running.delete(p));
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
