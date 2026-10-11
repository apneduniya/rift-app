/**
 * CLI versions this driver is written and tested against (ADR-0016 §2a, research §4 item 8).
 *
 * The box image installs exactly these. Bumping one means: install it, re-record the NDJSON
 * fixtures from the live binary, re-check the wire types in `claude-cli/protocol.ts` and
 * `codex/protocol.ts` (`codex app-server generate-ts`), and update these constants in the same PR.
 * `health()` reports a mismatch rather than refusing to run.
 */
export const PINNED_CLI_VERSIONS = {
  /** Claude Code. Flags checked against `claude --help` of this version. */
  claude: "2.1.296",
  /** Codex CLI. Wire types checked against `codex app-server generate-ts` of this version. */
  codex: "0.162.1",
} as const;
