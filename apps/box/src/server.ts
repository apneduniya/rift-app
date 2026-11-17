import { timingSafeEqual } from "node:crypto";
import { access, mkdir, readdir, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { AgentDriver, OneShotResult } from "@rift/agent-driver";
import { z } from "zod";
import { type Isolation, isolationOff } from "./isolation.js";
import { withDocuments } from "./documents.js";
import { convertOffice, inboxFile, MediaError, saveUpload } from "./media.js";
import type { MemoryWatch } from "./metrics.js";
import type { TranscribeResult, Transcriber } from "./transcriber.js";

/**
 * The box agent (ADR-0016 §2): a tiny HTTP server inside a household's box that drives the
 * unmodified CLI through @rift/agent-driver. Only the box manager may call it (per-box secret).
 * It never reads, logs or returns credential files, and never logs prompts.
 *
 * One box serves a household (§1a): every member who connects a plan has their own sign-in
 * (`account`, their user id) with its own CLI config folders, and every turn runs in the member's
 * or group's own folder with file tools denied everywhere else in the workspace.
 */
export type Provider = "claude" | "codex";
export type DriverSet = Partial<Record<Provider, AgentDriver>>;

export interface BoxAgentOptions {
  token: string;
  /** Turn working directories must be inside this folder (ADR-0016 §1a). */
  workspaceRoot: string;
  /** The CLI drivers signed in as `account` (a household member's user id). */
  drivers: (account: string) => DriverSet;
  /**
   * Folders a turn's file tools never touch besides other members' and groups' folders: the
   * sign-in folders of every account. Defaults to `<workspaceRoot>/accounts`.
   */
  signInRoot?: string;
  /** Voice notes to text (ADR-0014). Absent: every transcription answers `unavailable`. */
  transcriber?: { transcribe: Transcriber["transcribe"]; readonly pending: number };
  /** How often a long transcription stream sends a keep-alive line (default 15 s). */
  keepAliveMs?: number;
  /**
   * Leaving a family (ADR-0021 as built): stop and forget this account's CLI drivers before
   * `POST /accounts/remove` deletes its folders. Absent, account removal is refused: the
   * developer's shared box (BOX_ACCOUNTS=single) has one sign-in, the developer's own.
   */
  forgetAccount?: (account: string) => Promise<void>;
  /** The Codex model for `POST /review` (`BOX_REVIEW_MODEL_CODEX`); absent: `unavailable`. */
  reviewModelCodex?: string | undefined;
  /** Machine memory for `GET /metrics` (dynamic sizing); absent: `/metrics` answers 404. */
  memory?: Pick<MemoryWatch, "read">;
  /**
   * Separate system users per member (ADR-0026). Sets up each sign-in owner's user and each turn
   * folder before use. Default: off (everything as the agent's user, folders 0700).
   */
  isolation?: Pick<
    Isolation,
    | "mode"
    | "account"
    | "folder"
    | "planStatus"
    | "inboxModes"
    | "inboxSaved"
    | "reviewFolder"
    | "documentText"
  >;
  now?: () => number;
}

/** A sign-in started and not finished counts as in flight this long (OAuth codes expire sooner). */
export const SIGN_IN_OPEN_MS = 10 * 60_000;

/** Turns and sign-ins without an account (an older control plane) use this one. */
export const DEFAULT_ACCOUNT = "default";

const ProviderSchema = z.enum(["claude", "codex"]);
const Account = z.string().uuid().optional();
const TurnBody = z.strictObject({
  provider: ProviderSchema,
  account: Account,
  turnId: z.string().uuid(),
  prompt: z.string().min(1).max(200_000),
  mode: z.enum(["queue", "steer"]),
  cwd: z.string().min(1),
  resumeId: z.string().min(1).optional(),
  mcp: z.strictObject({ url: z.string().url(), turnToken: z.string().min(20) }),
  allowedTools: z.array(z.string().min(1)).max(100),
  maxTurns: z.number().int().min(1).max(50),
  wallClockMs: z
    .number()
    .int()
    .min(1_000)
    .max(15 * 60_000),
  model: z.string().min(1).optional(),
  /** Photos for Codex's image input; each must be inside the turn's own folder. */
  images: z.array(z.string().min(1).max(1_000)).max(10).optional(),
  /**
   * Documents for Codex, which can't open files (no shell): the box adds their text to the prompt,
   * fenced. Each must be inside the turn's own folder.
   */
  documents: z.array(z.string().min(1).max(1_000)).max(10).optional(),
});
/** A review is at most this long; the toolhost asks the person instead past it (ADR-0036). */
export const REVIEW_MAX_MS = 8_000;
/** The longest a review's folder slot waits for its CLI to say it is gone (see `/review`). */
export const REVIEW_EXIT_WAIT_MS = 30_000;
const ReviewBody = z.strictObject({
  provider: ProviderSchema,
  account: Account,
  cwd: z.string().min(1),
  // A model name only: it goes on the CLI's argv, so never anything that reads as a flag.
  model: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/)
    .optional(),
  system: z.string().min(1).max(8_192),
  prompt: z.string().min(1).max(8_192),
  // Below 1.5 s the CLI could never start in time (it needs at least 500 ms left after setup).
  timeoutMs: z.number().int().min(1_500).max(REVIEW_MAX_MS),
});
const MAX_BODY = 512 * 1024;
const MediaBody = z.strictObject({ folder: z.string().min(1).max(200), name: z.string().max(80) });
/** Top-level folders that hold one folder per member or group (ADR-0016 §1a). */
const SCOPED_FOLDERS = ["members", "groups"] as const;

export function createBoxAgent(opts: BoxAgentOptions): Server {
  const expected = Buffer.from(opts.token);
  const root = resolve(opts.workspaceRoot);
  const signInRoot = resolve(opts.signInRoot ?? join(root, "accounts"));
  const now = opts.now ?? Date.now;
  const isolation = opts.isolation ?? isolationOff(root);
  const users = isolation.mode === "users";
  // With separate users, all turns in one folder run as that folder's Unix user, and a process can
  // read the environment of another process of its own user (/proc/<pid>/environ), where Codex
  // keeps its turn token. So a folder runs turns of one driver (provider and plan) at a time: a
  // Claude turn waits while a Codex turn in the same folder runs, and vice versa. Turns of the
  // same driver are already serialised (or steered) by that driver.
  const onUser = new Map<
    string,
    { driver: string; count: number; idle: PromiseWithResolvers<void> }
  >();
  const enterUser = async (folder: string, driver: string): Promise<void> => {
    for (;;) {
      const r = onUser.get(folder);
      if (!r) {
        onUser.set(folder, { driver, count: 1, idle: Promise.withResolvers<void>() });
        return;
      }
      if (r.driver === driver) {
        r.count++;
        return;
      }
      await r.idle.promise;
    }
  };
  const leaveUser = (folder: string): void => {
    const r = onUser.get(folder);
    if (!r || --r.count > 0) return;
    onUser.delete(folder);
    r.idle.resolve();
  };
  // In flight, for `/metrics`: the box manager never stops a box with any of these (a stop drops
  // memory, so it would cut a turn or a sign-in off).
  let openTurns = 0;
  const openSignIns = new Map<string, number>();
  const signInsOpen = (): number => {
    for (const [k, at] of openSignIns) if (now() - at > SIGN_IN_OPEN_MS) openSignIns.delete(k);
    return openSignIns.size;
  };

  const authorised = (req: IncomingMessage): boolean => {
    const header = req.headers["x-rift-box-token"];
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    const got = Buffer.from(bearer ?? (typeof header === "string" ? header : ""));
    return got.length === expected.length && timingSafeEqual(got, expected);
  };
  /** The turn's own folder (`members/<id>` or `groups/<id>`), or null if cwd is elsewhere. */
  const ownFolder = (cwd: string): string | null => {
    if (!isAbsolute(cwd)) return null;
    const rel = relative(root, resolve(cwd));
    if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return null;
    const [top, id] = rel.split(sep);
    if (!top || !id || !(SCOPED_FOLDERS as readonly string[]).includes(top)) return null;
    return join(root, top, id);
  };
  /** Every other member's and group's folder, and all sign-ins (ADR-0016 §1a). */
  const denyFor = async (own: string): Promise<string[]> => {
    const deny = [signInRoot];
    for (const top of SCOPED_FOLDERS) {
      const entries = await readdir(join(root, top), { withFileTypes: true }).catch(() => []);
      for (const e of entries)
        if (e.isDirectory() && join(root, top, e.name) !== own) deny.push(join(root, top, e.name));
    }
    return deny;
  };
  /** With separate users every sign-in belongs to a member: a request must name the account. */
  const driverOf = (provider: unknown, account: unknown): AgentDriver | undefined => {
    const p = ProviderSchema.safeParse(provider);
    const a = Account.safeParse(account ?? undefined);
    if (!p.success || !a.success || (users && !a.data)) return undefined;
    return opts.drivers(a.data ?? DEFAULT_ACCOUNT)[p.data];
  };
  /**
   * A turn on someone else's plan can start: the owner's token lasts long enough, after a refresh
   * through the owner's own CLI if it was about to run out.
   */
  const planReady = async (account: string, own: string, provider: Provider): Promise<boolean> => {
    let status = await isolation.planStatus(account, own, provider);
    if (status === "stale") {
      const owners = opts.drivers(account)[provider];
      await owners?.refreshSignIn?.().catch(() => undefined);
      status = await isolation.planStatus(account, own, provider);
    }
    return status === "own" || status === "fresh";
  };
  /** The sign-in owner's user and folders, before a CLI runs on it. */
  const prepareAccount = async (account: unknown): Promise<void> => {
    if (typeof account === "string") await isolation.account(account);
  };

  return createServer((req, res) => {
    route(req, res).catch((error: unknown) => {
      if (res.headersSent) return void res.end();
      if (error instanceof MediaError) json(res, error.status, { error: error.message });
      else json(res, 500, { error: "internal" });
    });
  });

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!authorised(req)) return json(res, 401, { error: "unauthorised" });
    const url = new URL(req.url ?? "/", "http://box");
    const method = req.method ?? "GET";

    if (method === "GET" && url.pathname === "/health") {
      const out: Record<string, unknown> = {};
      for (const [name, d] of Object.entries(opts.drivers(DEFAULT_ACCOUNT)))
        if (d) out[name] = await d.health();
      return json(res, 200, out);
    }
    if (method === "GET" && url.pathname === "/metrics") {
      if (!opts.memory) return json(res, 404, { error: "not found" });
      return json(res, 200, {
        ...opts.memory.read(),
        busy: {
          turns: openTurns,
          transcriptions: opts.transcriber?.pending ?? 0,
          signIns: signInsOpen(),
        },
      });
    }
    if (method === "GET" && url.pathname === "/auth/status") {
      const provider = url.searchParams.get("provider");
      const account = url.searchParams.get("account");
      const d = driverOf(provider, account);
      if (!d) return json(res, 404, { error: "unknown provider" });
      await prepareAccount(account);
      const status = await d.authStatus();
      if (status.signedIn) openSignIns.delete(signInKey(provider, account));
      return json(res, 200, status);
    }
    if (method !== "POST") return json(res, 404, { error: "not found" });
    if (url.pathname === "/media/upload") {
      // Raw body: the file. Only the gateway calls this, for a known user's message (ADR-0014).
      const file = inboxFile(root, url.searchParams.get("folder"), url.searchParams.get("name"));
      const folder = dirname(dirname(file.absolute));
      await isolation.folder(folder);
      const bytes = await saveUpload(req, root, file, isolation.inboxModes);
      // Word and Excel: Otie reads the text the box makes from them (ADR-0037 §8).
      const path =
        file.class === "office" ? await convertOffice(file, isolation.inboxModes) : file.path;
      await isolation.inboxSaved?.(folder);
      return json(res, 200, { path, bytes });
    }
    const body = (await readJson(req)) as Record<string, unknown>;

    if (url.pathname === "/auth/start") {
      const d = driverOf(body["provider"], body["account"]);
      if (!d) return json(res, 404, { error: "unknown provider" });
      // The owner's user exists before the CLI's own sign-in runs as it.
      await prepareAccount(body["account"]);
      const started = await d.authStart();
      openSignIns.set(signInKey(body["provider"], body["account"]), now());
      return json(res, 200, started);
    }
    if (url.pathname === "/auth/code") {
      const code = z
        .strictObject({
          provider: z.literal("claude"),
          account: Account,
          code: z.string().min(4).max(400),
        })
        .safeParse(body);
      const d = code.success ? driverOf("claude", code.data.account) : undefined;
      if (!code.success || !d) return json(res, 400, { error: "bad request" });
      await d.authCode(code.data.code);
      openSignIns.delete(signInKey("claude", code.data.account));
      return json(res, 200, { ok: true });
    }
    if (url.pathname === "/accounts/remove") {
      // A member left the family: their sign-in folder and their own folder go. Idempotent.
      const a = z.strictObject({ account: z.string().uuid() }).safeParse(body);
      if (!a.success) return json(res, 400, { error: "bad request" });
      if (!opts.forgetAccount) return json(res, 409, { error: "accounts are not removable here" });
      const account = a.data.account;
      const folders = [
        [signInRoot, join(signInRoot, account)],
        [join(root, "members"), join(root, "members", account)],
      ] as const;
      if (folders.some(([parent, f]) => !directlyInside(f, parent)))
        return json(res, 400, { error: "bad request" });
      await opts.forgetAccount(account);
      for (const key of openSignIns.keys())
        if (key.endsWith(`:${account}`)) openSignIns.delete(key);
      for (const [, f] of folders) await rm(f, { recursive: true, force: true });
      return json(res, 200, { ok: true });
    }
    if (url.pathname === "/cancel") {
      const c = z
        .strictObject({ provider: ProviderSchema, account: Account, turnId: z.string().uuid() })
        .safeParse(body);
      const d = c.success ? driverOf(c.data.provider, c.data.account) : undefined;
      if (!c.success || !d) return json(res, 400, { error: "bad request" });
      await d.cancel(c.data.turnId);
      return json(res, 200, { ok: true });
    }
    if (url.pathname === "/media/transcribe") {
      const m = MediaBody.safeParse(body);
      if (!m.success) return json(res, 400, { error: "bad request" });
      const file = inboxFile(root, m.data.folder, m.data.name);
      if (file.class !== "audio") return json(res, 400, { error: "not audio" });
      const present = await access(file.absolute).then(
        () => true,
        () => false,
      );
      if (!present) return json(res, 404, { error: "no such file" });
      // NDJSON like /turn: a queue line, keep-alives while waiting, then exactly one result.
      res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store" });
      const t = opts.transcriber;
      // The gateway gave up (its deadline) or went away: drop or stop this note.
      const gone = new AbortController();
      res.on("close", () => {
        if (!res.writableFinished) gone.abort();
      });
      res.write(`${JSON.stringify({ type: "queued", ahead: t?.pending ?? 0 })}\n`);
      const keepAlive = setInterval(
        () => res.write(`${JSON.stringify({ type: "working" })}\n`),
        opts.keepAliveMs ?? 15_000,
      );
      try {
        const result: TranscribeResult = t
          ? await t.transcribe(file.absolute, gone.signal)
          : { status: "unavailable" };
        res.write(`${JSON.stringify({ type: "result", ...result })}\n`);
      } finally {
        clearInterval(keepAlive);
      }
      return void res.end();
    }
    if (url.pathname === "/review") {
      // ADR-0036 amendment: one tool-less call on the plan the person's turns use, beside the
      // turn that is waiting for it (never through its queue). Prompt and answer are not logged.
      const r = ReviewBody.safeParse(body);
      if (!r.success) return json(res, 400, { error: "bad request" });
      const own = ownFolder(r.data.cwd);
      if (!own || (users && resolve(r.data.cwd) !== own))
        return json(res, 400, { error: "cwd must be the member's or group's folder itself" });
      // Fail closed: no small model configured for ChatGPT plans on this box.
      const model = r.data.provider === "codex" ? opts.reviewModelCodex : (r.data.model ?? "haiku");
      if (!model) return json(res, 200, { ok: false, code: "unavailable" });
      const d = driverOf(r.data.provider, r.data.account);
      if (!d) return json(res, 404, { error: "unknown provider" });
      if (!d.oneShot) return json(res, 200, { ok: false, code: "unavailable" });
      const account = users ? r.data.account : undefined;
      const key = `${r.data.provider}:${account}`;
      const oneShot = d.oneShot.bind(d);
      // One deadline for everything (folder setup included): the answer is back by timeoutMs,
      // and the CLI gets only what is left. A part that is still slow then does nothing more.
      const deadline = now() + r.data.timeoutMs;
      const timeout = { ok: false, code: "timeout" } as const;
      const work = async (): Promise<OneShotResult | { ok: false; code: string }> => {
        await prepareAccount(r.data.account);
        await isolation.folder(own);
        if (now() >= deadline) return timeout;
        // Never a refresh here: it isn't bounded. A stale shared sign-in asks (the card); the
        // person's next turn refreshes it as before. Checked before taking the folder's slot, so
        // a slow helper never holds up the folder's other turns.
        const status = account ? await isolation.planStatus(account, own, r.data.provider) : "own";
        if (status !== "own" && status !== "fresh") return { ok: false, code: "auth_required" };
        const denyPaths = await denyFor(own);
        // Never in the turn folder: the CLI would read a CLAUDE.md or AGENTS.md the agent wrote.
        const review = await isolation.reviewFolder(own);
        const left = deadline - now();
        // A folder runs one driver at a time (see enterUser); a review never waits for another.
        // No await between this check and entering, so the slot is held only for the CLI.
        const busy = account !== undefined && (onUser.get(own)?.driver ?? key) !== key;
        if (left < 500 || busy) {
          await review.done();
          return busy ? { ok: false, code: "busy" } : timeout;
        }
        if (account) void enterUser(own, key); // same driver or free: enters at once
        openTurns++;
        // The slot is held until the CLI process is gone, not just until its answer: the drivers
        // answer first and stop the process after, and it runs as the folder's user, on a shared
        // plan holding that plan's token (ADR-0026). A driver that never says so frees it only
        // after REVIEW_EXIT_WAIT_MS, long after any kill path ends.
        const exited = Promise.withResolvers<void>();
        const bound = setTimeout(exited.resolve, REVIEW_EXIT_WAIT_MS);
        bound.unref();
        void exited.promise.then(async () => {
          clearTimeout(bound);
          openTurns--;
          if (account) leaveUser(own);
          await review.done().catch(() => undefined);
        });
        try {
          return await oneShot({
            cwd: review.dir,
            model,
            system: r.data.system,
            prompt: r.data.prompt,
            timeoutMs: left,
            denyPaths,
            onExited: () => exited.resolve(),
          });
        } catch (error) {
          exited.resolve(); // nothing is running: oneShot never throws once it has spawned
          throw error;
        }
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<typeof timeout>((done) => {
        timer = setTimeout(() => done(timeout), r.data.timeoutMs);
      });
      try {
        // Any failure (the helper, the review folder) is a plain `failed`: the toolhost asks.
        const answer = work().catch(() => ({ ok: false, code: "failed" }) as const);
        return json(res, 200, await Promise.race([answer, late]));
      } finally {
        clearTimeout(timer);
      }
    }
    if (url.pathname === "/turn") {
      const t = TurnBody.safeParse(body);
      if (!t.success)
        return json(res, 400, {
          error: "bad request",
          issues: t.error.issues.map((i) => i.path.join(".")),
        });
      const d = driverOf(t.data.provider, t.data.account);
      if (!d) return json(res, 404, { error: "unknown provider" });
      const own = ownFolder(t.data.cwd);
      if (!own)
        return json(res, 400, {
          error: "cwd must be a member's or group's folder inside the workspace",
        });
      const { provider: _provider, account: _account, documents, ...rest } = t.data;
      const outside = [...(rest.images ?? []), ...(documents ?? [])].some((p) => {
        const rel = relative(own, resolve(p));
        return !isAbsolute(p) || rel === "" || rel.startsWith("..") || isAbsolute(rel);
      });
      if (outside)
        return json(res, 400, { error: "images and documents must be inside the turn's folder" });
      // The CLI runs as another user in exactly the turn folder, never below it.
      if (users && resolve(t.data.cwd) !== own)
        return json(res, 400, { error: "cwd must be the member's or group's folder itself" });
      // Open from here, so /metrics never shows an idle box while documents are read (review bot
      // on #117: a resize could stop it mid-parse).
      openTurns++;
      // The worker hanging up at any point from here, documents included (they can take minutes),
      // cancels the turn or skips it: nobody would read its stream, and a re-run would run it
      // twice (review bot on #117). `res` closes when the connection does; `req`'s own close can
      // come as soon as its body is read.
      let gone = false;
      res.on("close", () => {
        if (res.writableEnded) return;
        gone = true;
        void d.cancel(t.data.turnId);
      });
      try {
        const request = {
          ...rest,
          // Codex can't open files: their text goes into its prompt, fenced (ADR-0014 gap).
          ...(t.data.provider === "codex" && documents?.length
            ? {
                // Read as the folder's own user (isolation), never as the agent.
                prompt: await withDocuments(rest.prompt, own, documents, isolation.documentText),
              }
            : {}),
          denyPaths: await denyFor(own),
        };
        await prepareAccount(t.data.account);
        await isolation.folder(own);
        if (!users) await mkdir(request.cwd, { recursive: true, mode: 0o700 });
        // NDJSON: one event per line; the stream always ends with one `result` or `error`.
        res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store" });
        const account = users ? t.data.account : undefined;
        if (account) await enterUser(own, `${t.data.provider}:${account}`);
        try {
          // Someone else's plan: the helper hands the run the plan's access token. One that runs
          // out too soon is refreshed by the owner's own CLI first; a signed-out owner ends the turn.
          const ready = account ? await planReady(account, own, t.data.provider) : true;
          if (!ready) {
            res.write(`${JSON.stringify({ type: "auth_required", provider: t.data.provider })}\n`);
            res.write(
              `${JSON.stringify({ type: "error", code: "auth_required", fatal: false, message: "The shared plan's sign-in has expired; its owner needs to reconnect it." })}\n`,
            );
          } else if (!gone && !req.socket.destroyed)
            for await (const event of d.turn(request)) res.write(`${JSON.stringify(event)}\n`);
        } finally {
          if (account) leaveUser(own);
        }
      } finally {
        openTurns--;
      }
      return void res.end();
    }
    return json(res, 404, { error: "not found" });
  }
}

/** True if `path` is a direct child of `dir` (one segment, no `..`). */
function directlyInside(path: string, dir: string): boolean {
  const rel = relative(resolve(dir), resolve(path));
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel) && !rel.includes(sep);
}

function signInKey(provider: unknown, account: unknown): string {
  return `${String(provider)}:${String(account ?? DEFAULT_ACCOUNT)}`;
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new RangeError("body too large");
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return typeof parsed === "object" && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}
