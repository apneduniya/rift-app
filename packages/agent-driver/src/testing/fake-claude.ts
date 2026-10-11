/**
 * A scripted stand-in for `claude` in stream-json mode, driven by an NDJSON replay fixture.
 * It answers control requests (`initialize`, `interrupt`, `get_usage`), replays the fixture when the
 * user message arrives, and exits when stdin closes, like the real CLI in print mode.
 */
import type { FakeChild } from "./fake-process.js";

export interface FakeClaudeScript {
  /** Lines replayed after the user message. */
  fixture?: string[] | undefined;
  vars?: Record<string, string> | undefined;
  /** Replay only lines before this many, then wait (a turn still running). */
  stopAfter?: number | undefined;
  /** Ignore `interrupt` (to test the kill fallback). */
  ignoreInterrupt?: boolean | undefined;
  /** Keep running after stdin closes (a wedged CLI). */
  ignoreStdinEnd?: boolean | undefined;
  /** Response for `get_usage`. */
  usage?: unknown;
  /** Exit with this code right after the user message instead of replaying. */
  crashWith?: { code: number; stderr?: string | undefined } | undefined;
}

export function scriptClaude(child: FakeChild, script: FakeClaudeScript): void {
  child.on("stdin-line", (line: string) => {
    const message = JSON.parse(line) as {
      type: string;
      request_id?: string;
      request?: { subtype?: string };
    };
    if (message.type === "control_request") {
      const subtype = message.request?.subtype;
      const respond = (response: unknown): void =>
        child.writeLine({
          type: "control_response",
          response: { subtype: "success", request_id: message.request_id, response },
        });
      if (subtype === "initialize") respond({ models: [] });
      else if (subtype === "get_usage") respond(script.usage ?? {});
      else if (subtype === "interrupt" && !script.ignoreInterrupt) {
        respond({});
        child.writeLine({
          type: "result",
          subtype: "error_during_execution",
          is_error: true,
          duration_ms: 50,
          num_turns: 1,
        });
      }
      return;
    }
    if (message.type === "user") {
      if (script.crashWith) {
        if (script.crashWith.stderr) child.writeStderr(script.crashWith.stderr);
        child.exit(script.crashWith.code);
        return;
      }
      const lines = script.fixture ?? [];
      child.replay(
        script.stopAfter === undefined ? lines : lines.slice(0, script.stopAfter),
        script.vars,
      );
    }
  });
  child.on("stdin-end", () => {
    if (!script.ignoreStdinEnd) child.exit(0);
  });
}
