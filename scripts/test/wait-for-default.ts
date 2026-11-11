import { vi } from "vitest";

/**
 * `vi.waitFor` gives up after 1 s by default, hard-coded in Vitest. During a full `pnpm check` the
 * CI box runs every package at once (load average above 20), and a wait on a socket event or a
 * Postgres row can take longer than that, so tests failed at random (OT-074). Here the default
 * is 15 s, inside the 30 s test timeout every suite that loads this sets. A wait still returns as soon as its check
 * passes, and a call that names its own timeout keeps it. Loaded with `setupFiles` by the suites
 * that wait on events.
 */
const WAIT_FOR_TIMEOUT_MS = 15_000;

const waitFor = vi.waitFor.bind(vi);
vi.waitFor = ((callback, options) =>
  waitFor(
    callback,
    typeof options === "number"
      ? { timeout: options }
      : { timeout: WAIT_FOR_TIMEOUT_MS, ...options },
  )) as typeof vi.waitFor;
