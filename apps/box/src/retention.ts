import type { Dirent } from "node:fs";
import { lstat, readdir, realpath, unlink } from "node:fs/promises";
import { join, sep } from "node:path";

/**
 * Inbox retention (ADR-0014 §5 as built): attachments in the turn folders' inboxes,
 * `<root>/members/<id>/inbox/*` and `<root>/groups/<id>/inbox/*`, are deleted 30 days after they
 * arrived (file modification time; the box agent writes each file once). Transcripts and the
 * message's media state live in Postgres and follow message retention, not this.
 */
export const INBOX_MAX_AGE_MS = 30 * 24 * 60 * 60_000;
/** The box agent sweeps when it starts and then once a day. */
export const INBOX_SWEEP_INTERVAL_MS = 24 * 60 * 60_000;

const SCOPES = ["members", "groups"] as const;

export interface InboxSweepResult {
  /** Files deleted. */
  deleted: number;
  /** Files younger than the limit. */
  kept: number;
  /** Entries left alone: symlinks, folders, anything not a regular file, folders outside root. */
  skipped: number;
  /** Deletes or reads that failed (counted, never thrown). */
  failed: number;
}

/**
 * Deletes inbox files older than `maxAgeMs`. Never follows a symlink: a symlinked scope, member,
 * inbox or file is skipped, and each inbox's real path must lie inside the workspace (the same
 * check as uploads). Only regular files directly in an inbox are touched, never `accounts/` (the
 * members' sign-ins) or anything else in a turn folder. Returns counts only.
 */
export async function sweepInboxes(
  root: string,
  opts: { now?: number; maxAgeMs?: number } = {},
): Promise<InboxSweepResult> {
  const cutoff = (opts.now ?? Date.now()) - (opts.maxAgeMs ?? INBOX_MAX_AGE_MS);
  const result: InboxSweepResult = { deleted: 0, kept: 0, skipped: 0, failed: 0 };
  let realRoot: string;
  try {
    realRoot = await realpath(root);
  } catch {
    return result; // No workspace yet: nothing to sweep.
  }

  for (const scope of SCOPES) {
    for (const owner of await dirs(join(root, scope), result)) {
      const inbox = join(root, scope, owner, "inbox");
      const stat = await lstat(inbox).catch(() => null);
      if (!stat) continue;
      if (!stat.isDirectory()) {
        result.skipped++;
        continue;
      }
      const real = await realpath(inbox).catch(() => null);
      if (!real || !real.startsWith(realRoot + sep)) {
        result.skipped++;
        continue;
      }
      let entries: Dirent[];
      try {
        entries = await readdir(inbox, { withFileTypes: true });
      } catch {
        result.failed++;
        continue;
      }
      for (const entry of entries) {
        if (!entry.isFile()) {
          result.skipped++; // Symlinks and folders are never followed or removed.
          continue;
        }
        const file = join(inbox, entry.name);
        try {
          const s = await lstat(file);
          if (!s.isFile()) result.skipped++;
          else if (s.mtimeMs >= cutoff) result.kept++;
          else {
            await unlink(file);
            result.deleted++;
          }
        } catch {
          result.failed++;
        }
      }
    }
  }
  return result;
}

/** Names of the real (non-symlink) folders in `dir`; none when it is missing or a symlink. */
async function dirs(dir: string, result: InboxSweepResult): Promise<string[]> {
  const stat = await lstat(dir).catch(() => null);
  if (!stat) return [];
  if (!stat.isDirectory()) {
    result.skipped++;
    return [];
  }
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => null);
  if (!entries) {
    result.failed++;
    return [];
  }
  const names: string[] = [];
  for (const e of entries) {
    if (e.isDirectory()) names.push(e.name);
    else result.skipped++;
  }
  return names;
}

/** Sweeps now and then every `intervalMs`, logging one line of counts each time. */
export function startInboxSweep(
  root: string,
  log: (line: string) => void = (line) => process.stdout.write(`${line}\n`),
  intervalMs = INBOX_SWEEP_INTERVAL_MS,
): () => void {
  const run = () =>
    void sweepInboxes(root).then(
      (r) => log(JSON.stringify({ event: "inbox_sweep", ...r })),
      () => log(JSON.stringify({ event: "inbox_sweep", error: true })),
    );
  run();
  const timer = setInterval(run, intervalMs).unref();
  return () => clearInterval(timer);
}
