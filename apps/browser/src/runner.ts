import {
  FillResponseSchema,
  mapOrigins,
  type PortalItem,
  PortalItemSchema,
  SecretLeak,
  SecretRedactor,
  type StartTask,
  type TaskError,
  type TaskStatus,
} from "@rift/vault";
import type { Browser, Page } from "playwright";
import { z } from "zod";

/**
 * One read in the browser VM (ADR-0018, ADR-0025): sign in with the saved login, hand any login
 * check to the parent's phone (Flow E1), read the student's work, and report it. Driven by code,
 * never by a model: the reader is fixed per platform, and nothing the page says changes what it
 * does. The username, password and any check code are fetched from the vault service for this
 * task only, typed into the page, registered with the redactor, and dropped at the end. Every
 * status that leaves the runner passes the redactor; a page that echoes a secret stops the read
 * (`redaction_blocked`). No screenshots, HTML or page text leave the VM, only validated items.
 */
export class ReadError extends Error {
  constructor(readonly code: TaskError) {
    super(code);
    this.name = "ReadError";
  }
}

/** `host:port` of each URL, for the VM's egress allowlist. */
export function egressTargets(vaultUrl: string, origins: readonly string[]): string[] {
  const out = new Set<string>();
  for (const u of [vaultUrl, ...origins]) {
    const url = new URL(u);
    out.add(`${url.hostname}:${url.port || (url.protocol === "https:" ? "443" : "80")}`);
  }
  return [...out];
}

export interface RunnerDeps {
  /** Sets the VM's egress allowlist to these `host:port` targets before the browser starts. */
  egress?: (targets: string[]) => Promise<void>;
  browser: () => Promise<Browser>;
  fetch?: typeof fetch;
  /** Codes only (never page text, URLs with queries, or values). */
  log?: (line: string) => void;
  sleep?: (ms: number) => Promise<void>;
  /** How often to look at a page waiting on a login check. */
  pollMs?: number;
}

export type StatusSink = (status: TaskStatus) => void;

const CodeSchema = z.strictObject({ code: z.string().nullable() });

const originOf = (url: string): string | null => {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
};

/** The page's login-check state, from markers the reader knows (fake portal and live hosts). */
async function checkOn(page: Page): Promise<"singpass" | "code" | "captcha" | null> {
  const host = originOf(page.url());
  if (host && new URL(host).hostname.endsWith(".singpass.gov.sg")) return "singpass";
  for (const kind of ["singpass", "code", "captcha"] as const)
    if ((await page.locator(`[data-check="${kind}"]`).count()) > 0) return kind;
  if ((await page.locator('input[autocomplete="one-time-code"]').count()) > 0) return "code";
  return null;
}

/** Reads one task to its end; reports status as it goes. Throws nothing. */
export async function runRead(
  task: StartTask,
  deps: RunnerDeps,
  report: StatusSink,
  signal: AbortSignal,
): Promise<TaskStatus> {
  const f = deps.fetch ?? fetch;
  const log = deps.log ?? (() => undefined);
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const pollMs = deps.pollMs ?? 1_000;
  const redactor = new SecretRedactor();
  const map = task.originMap ?? {};
  // Fake-portal origins only where explicitly allowed (development, or a dev-check template):
  // never in a production VM.
  if (
    Object.keys(map).length > 0 &&
    process.env["NODE_ENV"] === "production" &&
    process.env["BROWSER_DEV_ORIGINS_ALLOWED"] !== "1"
  )
    return { taskId: task.taskId, state: "failed", error: "blocked_origin" };
  const allowed = new Set(mapOrigins(task.allowedOrigins, map));
  const home = map[task.origin] ?? task.origin;

  const emit = (status: TaskStatus): TaskStatus => {
    try {
      report(redactor.assertClean(status));
      return status;
    } catch (error) {
      const blocked: TaskStatus = {
        taskId: task.taskId,
        state: "failed",
        error: error instanceof SecretLeak ? "redaction_blocked" : "error",
      };
      report(blocked);
      return blocked;
    }
  };

  const vault = async (path: "/fill" | "/check-code", body?: unknown) => {
    const r = await f(new URL(path, task.vaultUrl), {
      method: "POST",
      headers: {
        authorization: `Bearer ${task.taskToken}`,
        "content-type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) {
      await r.body?.cancel();
      throw new ReadError("vault_refused");
    }
    return r.json() as Promise<unknown>;
  };

  let browser: Browser | undefined;
  try {
    // The VM's own egress allowlist (ADR-0025): the vault service and this read's origins only.
    await deps.egress?.(egressTargets(task.vaultUrl, [...allowed]));
    browser = await deps.browser();
    const context = await browser.newContext({
      serviceWorkers: "block",
      acceptDownloads: false,
      javaScriptEnabled: true,
    });
    let blocked = 0;
    // Every request, page or subresource, to an origin outside the platform's list is aborted.
    await context.route("**/*", (route) => {
      const o = originOf(route.request().url());
      if (o && allowed.has(o)) return route.continue();
      blocked++;
      return route.abort("blockedbyclient");
    });
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    // Press Enter and wait for the next page: the URL changes on success and on an error alike
    // (the page is never read mid-navigation).
    const submit = async (field: ReturnType<Page["locator"]>) => {
      const before = page.url();
      await field.press("Enter");
      await page.waitForURL((u) => u.toString() !== before, { waitUntil: "load" });
    };
    const ensureAllowed = () => {
      const o = originOf(page.url());
      if (!o || !allowed.has(o)) throw new ReadError("blocked_origin");
    };
    if (signal.aborted) throw new ReadError("cancelled");

    // 1. SLS → "Login with MIMS".
    await page.goto(new URL("/login", home).toString());
    ensureAllowed();
    const mims = page.locator("#login-mims, a:has-text('Login with MIMS')").first();
    if ((await mims.count()) === 0) throw new ReadError("layout_changed");
    await Promise.all([page.waitForURL((u) => u.origin !== originOf(home)), mims.click()]);
    ensureAllowed();

    // 2. The password form, filled by code with the login fetched for exactly this task.
    const user = page.locator('input[name="username"], input[autocomplete="username"]').first();
    const pass = page.locator('input[type="password"]').first();
    if ((await user.count()) === 0 || (await pass.count()) === 0)
      throw new ReadError("layout_changed");
    const login = FillResponseSchema.parse(await vault("/fill", { origin: task.origin }));
    redactor.add(login.username);
    redactor.add(login.password);
    await user.fill(login.username);
    await pass.fill(login.password);
    login.password = "";
    await submit(pass);
    ensureAllowed();
    if ((await page.locator(".login-error, [role=alert]").count()) > 0)
      throw new ReadError("login_failed");

    // 3. A login check: the parent does it on their phone (Flow E1); the page moves on by itself.
    const until = Date.now() + task.checkTimeoutMs;
    // A check page may reload itself (Singpass polls): a look that races a navigation is retried.
    const lookOnce = async () => {
      for (let i = 0; ; i++) {
        try {
          await page.waitForLoadState("load");
          return await checkOn(page);
        } catch (error) {
          if (i >= 10 || error instanceof ReadError) throw error;
          await sleep(200);
        }
      }
    };
    // "No check" only when seen twice, apart: between two reloads the page is briefly empty.
    const look = async () => (await lookOnce()) ?? (await sleep(500), await lookOnce());
    const backOnSls = () =>
      page
        .waitForURL((u) => u.origin === originOf(home), { timeout: 5_000 })
        .then(
          () => true,
          () => false,
        );
    for (let shown = false; ; shown = true) {
      const kind = await look();
      // No check on the page. Before any was shown, that's no check at all. After one, the portal
      // has usually moved on, but a slow reload looks empty too (#16): only being back on SLS
      // ends the wait. A login form or an error means the portal gave up on the check (rejected
      // or expired), so that fails now rather than at the deadline. Otherwise look again.
      if (!kind) {
        if (!shown || (await backOnSls())) break;
        ensureAllowed();
        if ((await page.locator('input[type="password"], .login-error, [role=alert]').count()) > 0)
          throw new ReadError("login_failed");
        if (Date.now() > until) throw new ReadError("check_timeout");
        if (signal.aborted) throw new ReadError("cancelled");
        continue;
      }
      if (kind === "captcha") throw new ReadError("captcha");
      emit({ taskId: task.taskId, state: "waiting_check", check: { kind } });
      log(JSON.stringify({ event: "browser_check", kind }));
      if (Date.now() > until) throw new ReadError("check_timeout");
      if (signal.aborted) throw new ReadError("cancelled");
      if (kind === "code") {
        const { code } = CodeSchema.parse(await vault("/check-code"));
        if (code) {
          redactor.add(code);
          const input = page.locator('input[autocomplete="one-time-code"], input[name="otp"]');
          await input.first().fill(code);
          await submit(input.first());
          if ((await page.locator(".login-error, [role=alert]").count()) > 0)
            log(JSON.stringify({ event: "browser_check_code_wrong" }));
          continue;
        }
      }
      await sleep(pollMs);
      await page.waitForLoadState("load").catch(() => undefined);
    }
    emit({ taskId: task.taskId, state: "running" });

    // 4. Back on SLS: signed in. A sign-in check after saving stops here and reads nothing.
    await page.waitForURL((u) => u.origin === originOf(home), { timeout: 20_000 });
    ensureAllowed();
    if (task.verifyOnly) {
      log(JSON.stringify({ event: "browser_signed_in" }));
      return emit({ taskId: task.taskId, state: "done", items: [] });
    }
    if (!new URL(page.url()).pathname.startsWith("/assignments"))
      await page.goto(new URL("/assignments", home).toString());
    ensureAllowed();
    const rows = await page.locator("tr.work").evaluateAll((trs) =>
      trs.map((tr) => ({
        id: tr.getAttribute("data-id") ?? "",
        kind: tr.getAttribute("data-kind") ?? "",
        status: tr.getAttribute("data-status") ?? "",
        due: tr.getAttribute("data-due") ?? "",
        title: tr.querySelector(".title")?.textContent ?? "",
        subject: tr.querySelector(".subject")?.textContent ?? "",
        grade: tr.querySelector(".grade")?.textContent ?? "",
      })),
    );
    // A page that shows the password anywhere is treated as hostile: nothing leaves.
    if (redactor.contains(await page.content())) throw new ReadError("redaction_blocked");
    const items: PortalItem[] = [];
    for (const r of rows.slice(0, 500)) {
      const parsed = PortalItemSchema.safeParse({
        kind: r.kind,
        title: r.title,
        subject: r.subject || null,
        dueAt: r.due || null,
        status: r.status || null,
        grade: r.grade || null,
        sourceLabel: "SLS",
        externalId: r.id,
      });
      if (parsed.success) items.push(parsed.data);
    }
    if (rows.length > 0 && items.length === 0) throw new ReadError("layout_changed");
    log(JSON.stringify({ event: "browser_read", items: items.length, blocked }));
    return emit({ taskId: task.taskId, state: "done", items });
  } catch (error) {
    const code: TaskError =
      error instanceof ReadError
        ? error.code
        : error instanceof SecretLeak
          ? "redaction_blocked"
          : signal.aborted
            ? "cancelled"
            : "error";
    // The error's class only (never its message: it can quote page text or a URL).
    log(
      JSON.stringify({
        event: "browser_failed",
        error: code,
        ...(code === "error" && error instanceof Error ? { kind: error.name } : {}),
      }),
    );
    return emit({ taskId: task.taskId, state: "failed", error: code });
  } finally {
    redactor.clear();
    await browser?.close().catch(() => undefined);
  }
}
