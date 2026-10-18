import { isAbsolute } from "node:path";
import type { BoxProvider } from "@rift/box-manager";
import { BoatBoxProvider } from "@rift/box-provider-boat";
import { LocalBoxProvider } from "@rift/box-provider-local";
import { z } from "zod";
import { BoxConfigError } from "./config.js";

/**
 * Browser VMs (ADR-0018, ADR-0025): a second provider instance through the same provider-neutral
 * interface as household boxes, never the household box itself. `BROWSER_MODE` picks it:
 * - `off` (default): no browser; reads stay queued and the School page keeps its last data.
 * - `local`: one runner process per task on this machine (development; not an isolation boundary).
 * - `boat`: one Boat sandbox per family batch of reads from the browser template (`BROWSER_BOAT_TEMPLATE`), at the
 *   smallest machine type, destroyed after the task.
 */
const Env = z.object({
  BROWSER_MODE: z.enum(["off", "local", "boat"]).default("off"),
  RIFT_ENV: z.string().optional(),
  BROWSER_LOCAL_ROOT: z.string().refine(isAbsolute, "must be an absolute path").optional(),
  BROWSER_RUNNER_ENTRY: z.string().refine(isAbsolute, "must be an absolute path").optional(),
  BROWSER_LOCAL_PORTS: z
    .string()
    .regex(/^\d{2,5}-\d{2,5}$/)
    .default("4830-4869"),
  BOAT_API_KEY: z.string().min(1).optional(),
  BOAT_API_BASE: z.string().url().optional(),
  BOAT_ORG: z.string().min(1).optional(),
  BROWSER_BOAT_TEMPLATE: z.string().min(1).optional(),
});

export function browserProviderFromEnv(
  source: Readonly<Record<string, string | undefined>> = process.env,
): BoxProvider | null {
  const parsed = Env.safeParse(source);
  if (!parsed.success)
    throw new BoxConfigError(
      `browser configuration: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`,
    );
  const env = parsed.data;
  if (env.BROWSER_MODE === "off") return null;
  if (env.RIFT_ENV === "production" && env.BROWSER_MODE !== "boat")
    throw new BoxConfigError("production runs browser VMs on Boat: set BROWSER_MODE=boat");
  if (env.BROWSER_MODE === "local") {
    if (!env.BROWSER_LOCAL_ROOT || !env.BROWSER_RUNNER_ENTRY)
      throw new BoxConfigError(
        "BROWSER_MODE=local needs BROWSER_LOCAL_ROOT and BROWSER_RUNNER_ENTRY",
      );
    const [from, to] = env.BROWSER_LOCAL_PORTS.split("-").map(Number) as [number, number];
    return new LocalBoxProvider({
      root: env.BROWSER_LOCAL_ROOT,
      agentEntry: env.BROWSER_RUNNER_ENTRY,
      ports: { from, to },
      // Chromium needs its own cache folder; nothing else from the developer's environment.
      inheritEnv: ["PATH", "LANG", "TZ", "TMPDIR", "PLAYWRIGHT_BROWSERS_PATH"],
    });
  }
  if (!env.BOAT_API_KEY || !env.BROWSER_BOAT_TEMPLATE)
    throw new BoxConfigError("BROWSER_MODE=boat needs BOAT_API_KEY and BROWSER_BOAT_TEMPLATE");
  return new BoatBoxProvider({
    apiKey: env.BOAT_API_KEY,
    ...(env.BOAT_API_BASE ? { baseUrl: env.BOAT_API_BASE } : {}),
    template: env.BROWSER_BOAT_TEMPLATE,
    org: env.BOAT_ORG,
    // A read takes minutes; Boat's own auto-stop is the backstop if the worker dies mid-task.
    safetyTtlSeconds: 20 * 60,
  });
}
