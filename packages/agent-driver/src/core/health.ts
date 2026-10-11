import { execCli, parseVersion, type ProcessRuntime } from "./process.js";
import type { HealthStatus } from "./types.js";

/** Run `<binary> --version` and compare with the pinned version. No other side effects. */
export async function checkCliHealth(
  runtime: ProcessRuntime,
  binary: string,
  env: NodeJS.ProcessEnv,
  pinnedVersion: string,
): Promise<HealthStatus> {
  try {
    const { code, stdout } = await execCli(runtime, binary, ["--version"], {
      env,
      timeoutMs: 15_000,
    });
    const cliVersion = parseVersion(stdout);
    if (code !== 0 || cliVersion === undefined) {
      return {
        ok: false,
        pinnedVersion,
        error: `${binary} --version exited with code ${code ?? "null"}`,
      };
    }
    return { ok: true, cliVersion, pinnedVersion, versionMatches: cliVersion === pinnedVersion };
  } catch (error) {
    return {
      ok: false,
      pinnedVersion,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
