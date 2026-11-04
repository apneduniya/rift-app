import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { INBOX_MAX_AGE_MS, startInboxSweep, sweepInboxes } from "./retention.js";

const MEMBER = "01a12c9a-3c49-7125-be96-9a19350e0001";
const GROUP = "01a12c9a-3c49-7125-be96-9a19350e0002";
const NOW = Date.UTC(2026, 9, 18);
const DAY = 24 * 60 * 60_000;

/** A file whose modification time is `ageDays` before NOW. */
function file(path: string, ageDays: number): string {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, "x");
  const t = (NOW - ageDays * DAY) / 1000;
  utimesSync(path, t, t);
  return path;
}

function workspace(): string {
  return mkdtempSync(join(tmpdir(), "box-retention-"));
}

describe("inbox retention (ADR-0014 §5)", () => {
  it("deletes inbox files older than 30 days and keeps newer ones", async () => {
    const root = workspace();
    const old = file(join(root, "members", MEMBER, "inbox", "a.ogg"), 31);
    const fresh = file(join(root, "members", MEMBER, "inbox", "b.jpg"), 29);
    const groupOld = file(join(root, "groups", GROUP, "inbox", "c.pdf"), 90);
    const staleTmp = file(join(root, "members", MEMBER, "inbox", ".upload-0011"), 40);

    const r = await sweepInboxes(root, { now: NOW });
    expect(r).toEqual({ deleted: 3, kept: 1, skipped: 0, failed: 0 });
    expect(existsSync(old)).toBe(false);
    expect(existsSync(groupOld)).toBe(false);
    expect(existsSync(staleTmp)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
  });

  it("uses 30 days by default", () => {
    expect(INBOX_MAX_AGE_MS).toBe(30 * DAY);
  });

  it("never touches files outside the inboxes", async () => {
    const root = workspace();
    const signIn = file(join(root, "accounts", MEMBER, ".claude", "x.json"), 400);
    const notes = file(join(root, "members", MEMBER, "notes.md"), 400);
    const nested = file(join(root, "members", MEMBER, "inbox", "sub", "d.ogg"), 400);

    const r = await sweepInboxes(root, { now: NOW });
    expect(r.deleted).toBe(0);
    expect(r.skipped).toBe(1); // the folder inside the inbox
    for (const f of [signIn, notes, nested]) expect(existsSync(f)).toBe(true);
  });

  it("does not follow a symlinked inbox, member folder or scope out of the workspace", async () => {
    const root = workspace();
    const outside = workspace();
    const target = file(join(outside, "inbox", "e.ogg"), 400);
    const target2 = file(join(outside, MEMBER, "inbox", "f.ogg"), 400);
    const target3 = file(join(outside, "groups", GROUP, "inbox", "g.ogg"), 400);
    mkdirSync(join(root, "members", MEMBER), { recursive: true });
    symlinkSync(join(outside, "inbox"), join(root, "members", MEMBER, "inbox"));
    symlinkSync(join(outside, MEMBER), join(root, "members", GROUP));
    symlinkSync(join(outside, "groups"), join(root, "groups"));

    const r = await sweepInboxes(root, { now: NOW });
    expect(r).toEqual({ deleted: 0, kept: 0, skipped: 3, failed: 0 });
    for (const f of [target, target2, target3]) expect(existsSync(f)).toBe(true);
  });

  it("skips a symlinked file, even one pointing at an old file", async () => {
    const root = workspace();
    const outside = file(join(workspace(), "h.ogg"), 400);
    mkdirSync(join(root, "members", MEMBER, "inbox"), { recursive: true });
    symlinkSync(outside, join(root, "members", MEMBER, "inbox", "h.ogg"));

    const r = await sweepInboxes(root, { now: NOW });
    expect(r).toEqual({ deleted: 0, kept: 0, skipped: 1, failed: 0 });
    expect(existsSync(outside)).toBe(true);
    expect(existsSync(join(root, "members", MEMBER, "inbox", "h.ogg"))).toBe(true);
  });

  it("is fine with a missing workspace", async () => {
    expect(await sweepInboxes(join(workspace(), "nope"), { now: NOW })).toEqual({
      deleted: 0,
      kept: 0,
      skipped: 0,
      failed: 0,
    });
  });

  it("sweeps on start and logs counts only", async () => {
    const root = workspace();
    file(join(root, "members", MEMBER, "inbox", "secret-name.ogg"), 31 + (Date.now() - NOW) / DAY);
    const lines: string[] = [];
    const stop = startInboxSweep(root, (l) => lines.push(l));
    // Until the first sweep has logged, not a fixed 50 ms: a busy CI runner can take longer.
    await vi.waitFor(() => expect(lines).toHaveLength(1), { timeout: 5_000 });
    stop();
    expect(lines).toEqual([
      JSON.stringify({ event: "inbox_sweep", deleted: 1, kept: 0, skipped: 0, failed: 0 }),
    ]);
  });
});
