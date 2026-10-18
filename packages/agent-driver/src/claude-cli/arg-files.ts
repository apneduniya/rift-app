/*
 * Derived from rocky-proxy `claude-cli/src/arg-files.ts` (Apache-2.0).
 * Copyright 2026 General Action, Inc. and rocky-proxy contributors.
 * Modified for Rift: injectable directory root; Windows notes removed.
 * Licensed under the Apache License, Version 2.0; see LICENSE in this package.
 */
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Per-turn files for argv payloads that must not sit on the command line. In a box that matters
 * because the MCP config carries the turn token: on argv it is readable by any process via `ps`.
 * The directory is `mkdtemp` (0700), files are 0600, and `cleanup()` runs on every exit path.
 *
 * `groupReadable` (a box with separate users per member, ADR-0016): the directory is 0750 and the
 * files 0640, so the box's root helper can hand them to the turn folder's group and the CLI,
 * running as another user, can read them. Nobody else is in the agent's own group.
 */
export class ClaudeArgFiles {
  private dir: string | undefined;
  private counter = 0;

  constructor(
    private readonly root: string = tmpdir(),
    private readonly groupReadable = false,
  ) {}

  write(name: string, content: string): string {
    if (!this.dir) {
      this.dir = mkdtempSync(join(this.root, "rift-claude-args-"));
      if (this.groupReadable) chmodSync(this.dir, 0o750);
    }
    const file = join(this.dir, `${this.counter++}-${name}`);
    const mode = this.groupReadable ? 0o640 : 0o600;
    writeFileSync(file, content, { encoding: "utf8", mode });
    if (this.groupReadable) chmodSync(file, mode);
    return file;
  }

  get directory(): string | undefined {
    return this.dir;
  }

  /** Remove everything written. Never throws (runs on teardown paths). */
  cleanup(): void {
    if (!this.dir) return;
    const dir = this.dir;
    this.dir = undefined;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Deliberately ignored: a failed temp delete must not mask why the turn ended.
    }
  }
}
