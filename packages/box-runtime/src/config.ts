import { isAbsolute } from "node:path";
import {
  BOX_CLASSES,
  classRank,
  DEFAULT_WARM_POLICY,
  type SizingLimits,
  type WarmPolicy,
} from "@rift/box-manager";
import { z } from "zod";

/**
 * Box configuration from the environment. `BOX_MODE` picks the driver:
 * - `shared`: the developer's single box agent (BOX_AGENT_URL) on their own sign-in, for quick
 *   local testing. Never in production.
 * - `local`: one box agent process per household on this machine (development default).
 * - `boat`: Boat sandboxes (ADR-0016 §6a). The only mode allowed in production for now.
 * Credentials (BOAT_API_KEY, keys) are read here, server-side, and never logged.
 */
const Mode = z.enum(["shared", "local", "boat"]);
const abs = z.string().refine(isAbsolute, "must be an absolute path");
const Ports = z
  .string()
  .regex(/^\d{2,5}-\d{2,5}$/)
  .transform((s) => {
    const [from, to] = s.split("-").map(Number) as [number, number];
    return { from, to };
  });

/** Whole minutes, at most 25: under Boat's 30-minute safety auto-stop. */
const minutes = z.coerce.number().min(0).max(25);
const Hours = z
  .string()
  .regex(/^\d{1,2}-\d{1,2}$/)
  .transform((s) => {
    const [from, to] = s.split("-").map(Number) as [number, number];
    return { from, to };
  })
  .refine((h) => h.from < 24 && h.to < 24, "hours are 0–23");

const Env = z.object({
  BOX_MODE: Mode.optional(),
  RIFT_ENV: z.string().optional(),
  BOX_AGENT_URL: z.string().url().optional(),
  BOX_AGENT_TOKEN: z.string().min(24).optional(),
  BOX_WORKSPACE_ROOT: abs.optional(),
  BOX_LOCAL_ROOT: abs.optional(),
  BOX_AGENT_ENTRY: abs.optional(),
  BOX_LOCAL_PORTS: Ports.default({ from: 4910, to: 4999 }),
  /** `0` turns the shared-box fallback for box-less turns off in local mode. */
  BOX_DEV_FALLBACK: z.enum(["0", "1"]).default("1"),
  BOAT_API_KEY: z.string().min(1).optional(),
  BOAT_API_BASE: z.string().url().optional(),
  BOAT_TEMPLATE: z.string().min(1).optional(),
  /**
   * Hosts besides the CLI providers that a box's egress firewall allows (comma-separated: the
   * toolhost), as the template lists them. Only used to put that list back when a Boat restore lost
   * it (OT-056).
   */
  BOAT_EGRESS_HOSTS: z
    .string()
    .optional()
    .transform((v) =>
      (v ?? "")
        .split(",")
        .map((h) => h.trim())
        .filter(Boolean),
    )
    .pipe(z.array(z.string().regex(/^[A-Za-z0-9.-]+$/, "a hostname"))),
  /** Dynamic sizing caps (ADR-0016, 2026-10-18): the smallest and largest class a box gets. */
  BOX_MIN_CLASS: z.enum(BOX_CLASSES).default("small"),
  // `standard` while Boat is on its trial (no `large` until 2026-10-24); raise to `large` after.
  BOX_MAX_CLASS: z.enum(BOX_CLASSES).default("standard"),
  /**
   * Deprecated, for testing only: every Boat box at this one type, overriding dynamic sizing.
   * Unset (the default): the manager picks a class per start.
   */
  BOAT_MACHINE_TYPE: z.enum(["small", "default", "large", "xlarge"]).optional(),
  /** What the `large` class runs on; `xlarge` must be allowed explicitly ($100 Boat plan). */
  BOAT_LARGE_TYPE: z.enum(["large", "xlarge"]).default("large"),
  BOAT_ORG: z.string().min(1).optional(),
  /** Starts per 24 h on the Boat plan: 200 on $20, 840 on $100 (docs.boat.dev/limits.md). */
  BOAT_STARTS_PER_DAY: z.coerce.number().int().positive().default(200),
  /** How often to read a Boat sandbox's state while it comes up (≥ 250; 429s seen near 2/s). */
  BOAT_POLL_MS: z.coerce.number().int().min(250).max(5_000).default(500),
  /**
   * This release's box agent bundle (ADR-0037): a .tgz the image ships, installed in place in any
   * box whose agent is another version. Unset: boxes keep the agent their template had.
   */
  BOX_AGENT_BUNDLE: z.string().min(1).optional(),
  /**
   * Adaptive warm window (ADR-0016 §8, 2026-10-18), in minutes: in the household's active hours
   * or a conversation, in its other daytime hours, and at night. Defaults: cost-model.md.
   */
  BOX_WARM_ACTIVE_MIN: minutes.default(DEFAULT_WARM_POLICY.activeMs / 60_000),
  BOX_WARM_QUIET_MIN: minutes.default(DEFAULT_WARM_POLICY.quietMs / 60_000),
  BOX_WARM_NIGHT_MIN: minutes.default(DEFAULT_WARM_POLICY.nightMs / 60_000),
  /** Night in the household's local time, `from-to` hours, e.g. `22-7`. */
  BOX_WARM_NIGHT_HOURS: Hours.default({
    from: DEFAULT_WARM_POLICY.nightFrom,
    to: DEFAULT_WARM_POLICY.nightTo,
  }),
  /**
   * The fleet's monthly box budget in USD (cost cap). Default 20: the Boat $20 plan, which comes
   * back in full as sandbox time, so spend under it costs nothing extra. `0` turns the cap off.
   */
  BOX_MONTHLY_BUDGET_USD: z.coerce.number().min(0).default(20),
  BOX_SECRET_KMS_KEY_ID: z.string().min(1).optional(),
  BOX_SECRET_DEV_KEY: z
    .string()
    .regex(/^[0-9a-f]{64}$/i, "must be 64 hex characters (openssl rand -hex 32)")
    .optional(),
});

export interface SharedEndpointConfig {
  url: string;
  token: string;
  workspaceRoot: string;
}

export type BoxConfig =
  | { mode: "shared"; shared: SharedEndpointConfig }
  | {
      mode: "local";
      root: string;
      agentEntry: string;
      ports: { from: number; to: number };
      fallback: SharedEndpointConfig | null;
      keys: KeyConfig;
      sizing: SizingLimits;
      warm: WarmConfig;
    }
  | {
      mode: "boat";
      apiKey: string;
      apiBase: string | undefined;
      template: string;
      egressHosts: string[];
      /** Deprecated fixed type (testing only); undefined means dynamic sizing. */
      machineType: "small" | "default" | "large" | "xlarge" | undefined;
      largeType: "large" | "xlarge";
      org: string | undefined;
      keys: KeyConfig;
      sizing: SizingLimits;
      warm: WarmConfig;
      startsPerDay: number;
      pollMs: number;
      /** Path of this release's box agent bundle (ADR-0037); unset: no in-place updates. */
      agentBundle: string | undefined;
    };

/** The adaptive warm window and the fleet's monthly budget (undefined: no cap). */
export interface WarmConfig {
  policy: WarmPolicy;
  monthlyBudgetUsd: number | undefined;
}

export type KeyConfig = { kmsKeyId: string } | { devKey: string };

export class BoxConfigError extends Error {
  override name = "BoxConfigError";
}

export function parseBoxConfig(source: Readonly<Record<string, string | undefined>>): BoxConfig {
  const parsed = Env.safeParse(source);
  if (!parsed.success)
    throw new BoxConfigError(
      `box configuration: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`,
    );
  const env = parsed.data;
  const production = env.RIFT_ENV === "production";
  const mode = env.BOX_MODE ?? (env.BOX_AGENT_URL ? "shared" : "local");
  const shared =
    env.BOX_AGENT_URL && env.BOX_AGENT_TOKEN && env.BOX_WORKSPACE_ROOT
      ? {
          url: env.BOX_AGENT_URL.replace(/\/$/, ""),
          token: env.BOX_AGENT_TOKEN,
          workspaceRoot: env.BOX_WORKSPACE_ROOT,
        }
      : null;

  const sizing: SizingLimits = { min: env.BOX_MIN_CLASS, max: env.BOX_MAX_CLASS };
  const warm: WarmConfig = {
    policy: {
      ...DEFAULT_WARM_POLICY,
      activeMs: env.BOX_WARM_ACTIVE_MIN * 60_000,
      quietMs: env.BOX_WARM_QUIET_MIN * 60_000,
      nightMs: env.BOX_WARM_NIGHT_MIN * 60_000,
      nightFrom: env.BOX_WARM_NIGHT_HOURS.from,
      nightTo: env.BOX_WARM_NIGHT_HOURS.to,
    },
    monthlyBudgetUsd: env.BOX_MONTHLY_BUDGET_USD > 0 ? env.BOX_MONTHLY_BUDGET_USD : undefined,
  };
  if (classRank(sizing.min) > classRank(sizing.max))
    throw new BoxConfigError("BOX_MIN_CLASS is larger than BOX_MAX_CLASS");
  if (production && mode !== "boat")
    throw new BoxConfigError("production runs boxes on Boat: set BOX_MODE=boat");
  const keys = (): KeyConfig => {
    if (env.BOX_SECRET_KMS_KEY_ID) return { kmsKeyId: env.BOX_SECRET_KMS_KEY_ID };
    if (production) throw new BoxConfigError("BOX_SECRET_KMS_KEY_ID is required in production");
    if (!env.BOX_SECRET_DEV_KEY)
      throw new BoxConfigError(
        "set BOX_SECRET_DEV_KEY (openssl rand -hex 32) or BOX_SECRET_KMS_KEY_ID",
      );
    return { devKey: env.BOX_SECRET_DEV_KEY };
  };

  if (mode === "shared") {
    if (!shared)
      throw new BoxConfigError(
        "BOX_MODE=shared needs BOX_AGENT_URL, BOX_AGENT_TOKEN and BOX_WORKSPACE_ROOT",
      );
    return { mode, shared };
  }
  if (mode === "local") {
    if (!env.BOX_LOCAL_ROOT || !env.BOX_AGENT_ENTRY)
      throw new BoxConfigError("BOX_MODE=local needs BOX_LOCAL_ROOT and BOX_AGENT_ENTRY");
    return {
      mode,
      root: env.BOX_LOCAL_ROOT,
      agentEntry: env.BOX_AGENT_ENTRY,
      ports: env.BOX_LOCAL_PORTS,
      fallback: env.BOX_DEV_FALLBACK === "1" ? shared : null,
      keys: keys(),
      sizing,
      warm,
    };
  }
  if (!env.BOAT_API_KEY || !env.BOAT_TEMPLATE)
    throw new BoxConfigError("BOX_MODE=boat needs BOAT_API_KEY and BOAT_TEMPLATE");
  return {
    mode,
    apiKey: env.BOAT_API_KEY,
    apiBase: env.BOAT_API_BASE,
    template: env.BOAT_TEMPLATE,
    egressHosts: env.BOAT_EGRESS_HOSTS,
    machineType: env.BOAT_MACHINE_TYPE,
    largeType: env.BOAT_LARGE_TYPE,
    org: env.BOAT_ORG,
    keys: keys(),
    sizing,
    warm,
    startsPerDay: env.BOAT_STARTS_PER_DAY,
    pollMs: env.BOAT_POLL_MS,
    agentBundle: env.BOX_AGENT_BUNDLE,
  };
}
