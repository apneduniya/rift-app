import { execFile, spawn } from "node:child_process";
import { chmodSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { chmod, mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ProcessRuntime } from "@rift/agent-driver";
import {
  DOCUMENT_NAME,
  type DocumentText,
  documentText,
  PDFTOTEXT_MAX_BYTES,
  PDFTOTEXT_TIMEOUT_MS,
} from "./documents.js";

/**
 * Separate system users per member (ADR-0026, Adarsh 2026-10-18). In a household box:
 * - every member has a Unix user that alone owns `accounts/<id>` (their CLI config folders: their
 *   own sign-in and session transcripts, and one folder per shared plan they use), 0700;
 * - every chat group has a Unix user that owns `accounts/group-<id>` the same way;
 * - every member's folder `members/<id>` and group folder `groups/<id>` belongs to the agent with
 *   the member's or group's Unix group (2770);
 * - a turn's CLI runs as the folder's own user (the member, or the group). On someone else's plan
 *   (a parent's shared plan) the root helper hands the run that plan's access token, never the
 *   owner's files: neither side can read the other's folder, transcripts or sign-in.
 *
 * The agent stays unprivileged (`rift`) and asks the root helper `rift-userctl` (through one sudoers
 * rule) to create users, fix folder ownership, start a CLI as a user, check a shared plan's token
 * and remove a member. The agent itself never reads a sign-in or a token.
 *
 * `off` keeps everything as the agent's own user: local development on macOS, the shared dev box,
 * and tests. It is logged once at start and refused in production.
 */
export type IsolationMode = "users" | "off";
export type PlanStatus = "own" | "fresh" | "stale" | "missing";

export interface Isolation {
  readonly mode: IsolationMode;
  /** Agent start: top-level folders, and existing folders migrated to the right owners. */
  prepare(): Promise<void>;
  /** A member's user and `accounts/<id>` with `.claude`, `.codex`. Idempotent. */
  account(id: string): Promise<void>;
  /** A turn folder (`<root>/members/<id>` or `<root>/groups/<id>`) and its user. Idempotent. */
  folder(absolute: string): Promise<void>;
  /**
   * Can a turn in `folder` on `owner`'s plan start: `own` (the folder's own plan, nothing to hand
   * over), else the owner's token is `fresh`, `stale` (refresh through the owner's CLI first) or
   * `missing` (the owner is signed out).
   */
  planStatus(owner: string, folder: string, cli: "claude" | "codex"): Promise<PlanStatus>;
  /** How the drivers signed in as `account` start their CLI. Undefined: as the agent. */
  runtime(account: string): Partial<ProcessRuntime> | undefined;
  /** Leaving the family: stop the member's CLIs, delete their sign-in, folder, user and group. */
  removeMember(id: string): Promise<void>;
  /**
   * After a file is saved to a folder's inbox: the helper sets the folder up again (not cached), so
   * the inbox and its files carry the folder's group even if the inbox was made while the folder
   * had lost its setgid bit (live run 2: a photo the CLI's user could not read). Users mode only.
   */
  inboxSaved?(absolute: string): Promise<void>;
  /**
   * The text of a document in a member's or group's inbox, for Codex's prompt (ADR-0014), or null.
   * With separate users the helper reads it as the folder's own user, as it runs the CLIs: poppler
   * parses an untrusted PDF, and that user can rename the inbox or plant a symlink in it, so
   * neither may happen as the agent (`rift`), which owns every folder and holds the box token
   * (review bot on #117). Off: as the agent's user, like the CLIs there.
   */
  documentText: DocumentText;
  /** Mode for inbox folders and files the agent writes: readable by the folder's group. */
  readonly inboxModes: { dir: number; file: number };
  /**
   * A fresh, empty folder for one review (ADR-0036) that the CLI can't write, so nothing the agent
   * wrote (a CLAUDE.md, an AGENTS.md) is read. The CLI still runs as `folder`'s user. `done`
   * removes it.
   */
  reviewFolder(folder: string): Promise<{ dir: string; done: () => Promise<void> }>;
}

/** A fresh, empty review folder with `mode`. */
async function emptyFolder(parent: string, mode: number): Promise<string> {
  const dir = await mkdtemp(join(parent, "rift-review-"));
  await chmod(dir, mode);
  return dir;
}

/**
 * The first of `dir` and its parents that someone other than this process's user may write, or
 * null: writable by others, or by a group that isn't the user's own (a user-private group, as on
 * Ubuntu, is the user alone). Claude Code reads CLAUDE.md from every parent of its working folder,
 * and Codex AGENTS.md up to the project root, so a review folder must sit where nobody else can
 * plant one (review bot on #101): never under /tmp.
 */
export async function writableAncestor(
  dir: string,
  opts: { ownGid?: number; trustedUpTo?: string } = {},
): Promise<string | null> {
  const ownGid = opts.ownGid ?? process.getgid?.() ?? -1;
  // Tests stop at a folder they made themselves: a checkout may sit under /tmp (local CI).
  const stop = resolve(opts.trustedUpTo ?? "/");
  for (let d = resolve(dir); ; d = dirname(d)) {
    const s = await stat(d);
    if ((s.mode & 0o002) !== 0 || ((s.mode & 0o020) !== 0 && s.gid !== ownGid)) return d;
    if (d === stop || d === dirname(d)) return null;
  }
}

/**
 * Isolation off: review folders' default root, in the agent user's own state folder
 * (`$XDG_STATE_HOME/rift-review`, else `~/.local/state/rift-review`), outside the workspace,
 * where a turn could plant a CLAUDE.md the review would read from a parent.
 */
export function defaultReviewRoot(env: NodeJS.ProcessEnv = process.env): string {
  const state = env["XDG_STATE_HOME"] || join(homedir(), ".local", "state");
  return join(state, "rift-review");
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SCOPES = ["members", "groups"] as const;
/** The helper's fixed folder for per-turn argument files (`ARG_ROOT` in userctl.conf). */
export const ARG_ROOT = "/tmp/rift-args";
const ARG_DIR = /^\/tmp\/rift-args\/rift-claude-args-[A-Za-z0-9]{6}$/;
export const HELPER = "/opt/rift/bin/rift-userctl";
export const SUDO = "/usr/bin/sudo";

function uuid(id: string): string {
  if (!UUID.test(id)) throw new Error("isolation: not a member id");
  return id;
}

/** `members/<id>` or `groups/<id>` under `root`, exactly, or null. */
export function scopeOf(
  root: string,
  folder: string,
): { kind: (typeof SCOPES)[number]; id: string } | null {
  if (!isAbsolute(folder)) return null;
  const rel = relative(root, resolve(folder));
  const parts = rel.split(sep);
  if (parts.length !== 2) return null;
  const [kind, id] = parts as [string, string];
  if (!(SCOPES as readonly string[]).includes(kind) || !UUID.test(id)) return null;
  return { kind: kind as (typeof SCOPES)[number], id };
}

/**
 * Where review folders go with separate users: made by the helper's `prepare`, the agent's, 0711,
 * every parent root-owned and writable by root only. The helper takes `--cwd` only inside it.
 */
export const REVIEW_ROOT = "/var/lib/rift-review";

/**
 * Isolation off (development only; production refuses it): everything runs as the agent's user,
 * folders are created 0700 as before. Review folders go in `review.root` (default
 * {@link defaultReviewRoot}, 0700), never inside the workspace, and are refused if anyone else can
 * write it or a parent (up to `review.trustedUpTo`, a test seam).
 */
export function isolationOff(
  root: string,
  review: { root?: string; trustedUpTo?: string } = {},
): Isolation {
  const reviewRoot = resolve(review.root ?? defaultReviewRoot());
  const workspace = resolve(root);
  return {
    mode: "off",
    prepare: async () => undefined,
    account: async (id) => {
      for (const sub of [".claude", ".codex"])
        await mkdir(join(root, "accounts", id, sub), { recursive: true, mode: 0o700 });
    },
    folder: async (absolute) => void (await mkdir(absolute, { recursive: true, mode: 0o700 })),
    runtime: () => undefined,
    planStatus: async () => "own",
    removeMember: async () => undefined,
    documentText: (path) => documentText(path),
    inboxModes: { dir: 0o700, file: 0o600 },
    // One user for everything here: no write bit, so the CLI can't write it either.
    reviewFolder: async () => {
      const rel = relative(workspace, reviewRoot);
      if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel)))
        throw new Error("isolation: review folders never go inside the workspace");
      await mkdir(reviewRoot, { recursive: true, mode: 0o700 });
      const open = await writableAncestor(
        reviewRoot,
        review.trustedUpTo ? { trustedUpTo: review.trustedUpTo } : {},
      );
      if (open) throw new Error("isolation: the review folder's parents must be yours alone");
      const dir = await emptyFolder(reviewRoot, 0o555);
      return { dir, done: () => rm(dir, { recursive: true, force: true }) };
    },
  };
}

/** Runs the helper through sudo; resolves with its standard output. */
export type ExecHelper = (
  args: readonly string[],
  limits?: { timeout: number; maxBuffer: number },
) => Promise<string>;

export interface UserIsolationOptions {
  root: string;
  /** Test seams. */
  exec?: ExecHelper;
  spawn?: ProcessRuntime["spawn"];
  sudo?: string;
  helper?: string;
  /** Where review folders go (test seam); the helper accepts them only in REVIEW_ROOT. */
  reviewRoot?: string;
}

/** Per-member Unix users through the root helper (the Boat template and the Docker image). */
export function isolationUsers(opts: UserIsolationOptions): Isolation {
  const root = resolve(opts.root);
  const sudo = opts.sudo ?? SUDO;
  const helper = opts.helper ?? HELPER;
  const exec: ExecHelper =
    opts.exec ??
    ((args, limits) =>
      new Promise((ok, fail) => {
        execFile(
          sudo,
          ["-n", helper, ...args],
          limits ?? { timeout: 60_000 },
          (error, out, stderr) => {
            if (error)
              fail(new Error(`rift-userctl ${args[0]} failed: ${stderr.trim().slice(-200)}`));
            else ok(out);
          },
        );
      }));
  const spawnFn = opts.spawn ?? ((command, args, options) => spawn(command, [...args], options));
  // Each user and folder is set up once per agent process (a box start is a fresh process).
  const done = new Map<string, Promise<void>>();
  // Open review folders → the turn folder whose user runs the review.
  const reviews = new Map<string, string>();
  const once = (key: string, args: string[]): Promise<void> => {
    let p = done.get(key);
    if (!p) {
      p = exec(args).then(() => undefined);
      done.set(key, p);
      p.catch(() => done.delete(key));
    }
    return p;
  };
  return {
    mode: "users",
    prepare: async () => {
      await exec(["prepare"]);
      mkdirSync(ARG_ROOT, { recursive: true, mode: 0o711 });
      chmodSync(ARG_ROOT, 0o711);
    },
    account: (id) => once(`a:${id}`, ["ensure-account", uuid(id)]),
    folder: (absolute) => {
      const scope = scopeOf(root, absolute);
      if (!scope) return Promise.reject(new Error("isolation: not a member's or group's folder"));
      const verb = scope.kind === "members" ? "ensure-member" : "ensure-group";
      return once(`${scope.kind}:${scope.id}`, [verb, scope.id]);
    },
    inboxSaved: async (absolute) => {
      const scope = scopeOf(root, absolute);
      if (!scope) throw new Error("isolation: not a member's or group's folder");
      await exec([scope.kind === "members" ? "ensure-member" : "ensure-group", scope.id]);
    },
    runtime: (account) => {
      uuid(account);
      return {
        spawn: (command, args, options) => {
          const cli = basename(command);
          if (cli !== "claude" && cli !== "codex") throw new Error("isolation: unknown CLI");
          const cwd = options.cwd === undefined ? undefined : String(options.cwd);
          // A review runs as its folder's user, in the empty review folder (`--cwd`).
          const review = cwd === undefined ? undefined : reviews.get(cwd);
          const scope = cwd === undefined ? null : scopeOf(root, review ?? cwd);
          if (cwd !== undefined && !scope)
            throw new Error("isolation: a CLI runs in a member's or group's folder only");
          // The turn's own argument files (Claude's settings and MCP config): handed to the turn
          // folder's group by the helper.
          const grant = args.map((a) => dirname(a)).find((d) => ARG_DIR.test(d));
          return spawnFn(
            sudo,
            [
              "-n",
              helper,
              "run",
              account,
              scope?.kind ?? "none",
              scope?.id ?? "-",
              ...(grant ? ["--grant", grant] : []),
              ...(review && cwd ? ["--cwd", cwd] : []),
              "--",
              cli,
              ...args,
            ],
            options,
          );
        },
      };
    },
    planStatus: async (owner, folder, cli) => {
      uuid(owner);
      const scope = scopeOf(root, folder);
      if (!scope) throw new Error("isolation: not a member's or group's folder");
      if (scope.kind === "members" && scope.id === owner) return "own";
      const out = (await exec(["plan-status", owner, cli])).trim();
      if (out === "fresh" || out === "stale" || out === "missing") return out;
      throw new Error("isolation: unexpected plan status");
    },
    removeMember: async (id) => {
      await exec(["remove-member", uuid(id)]);
      for (const key of [`a:${id}`, `members:${id}`]) done.delete(key);
    },
    // Only `<folder>/inbox/<document name>`: the helper builds the path again from these parts.
    documentText: async (absolute) => {
      const inbox = dirname(absolute);
      const scope = scopeOf(root, dirname(inbox));
      const name = basename(absolute);
      if (
        absolute !== resolve(absolute) ||
        !scope ||
        basename(inbox) !== "inbox" ||
        !DOCUMENT_NAME.test(name)
      )
        return null;
      // A little longer than the helper's own limit, for sudo's start.
      return exec(["read-document", scope.kind, scope.id, name], {
        timeout: PDFTOTEXT_TIMEOUT_MS + 5_000,
        maxBuffer: PDFTOTEXT_MAX_BYTES,
      }).catch(() => null);
    },
    inboxModes: { dir: 0o750, file: 0o640 },
    // The agent owns it (0755): the folder's user can enter it, never write it.
    reviewFolder: async (folder) => {
      if (!scopeOf(root, folder)) throw new Error("isolation: not a member's or group's folder");
      const dir = await emptyFolder(opts.reviewRoot ?? REVIEW_ROOT, 0o755);
      reviews.set(dir, folder);
      return {
        dir,
        done: async () => {
          reviews.delete(dir);
          await rm(dir, { recursive: true, force: true });
        },
      };
    },
  };
}

/**
 * The mode from `BOX_ISOLATION` (`users` or `off`). Unset means `off`, except in production,
 * where a box without isolation must not start.
 */
export function isolationMode(env: NodeJS.ProcessEnv = process.env): IsolationMode {
  const v = env["BOX_ISOLATION"];
  if (v === "users" || v === "off") return v;
  if (v) throw new Error(`BOX_ISOLATION must be "users" or "off", not "${v}"`);
  if (env["NODE_ENV"] === "production")
    throw new Error("BOX_ISOLATION is not set: a production box runs with isolation (users)");
  return "off";
}
