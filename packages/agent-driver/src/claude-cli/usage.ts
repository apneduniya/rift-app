/*
 * Derived from rocky-proxy `claude-cli/src/usage.ts` (Apache-2.0).
 * Copyright 2026 General Action, Inc. and rocky-proxy contributors.
 * Modified for Rift: injectable runtime and allowlisted env; probe runs with no MCP servers and no
 * user/local settings.
 * Licensed under the Apache License, Version 2.0; see LICENSE in this package.
 */
import type { ProcessRuntime } from "../core/process.js";
import type { RateLimits, RateLimitWindow } from "../core/usage.js";
import { BASE_ARGS } from "./options.js";
import { ClaudeCliTransport } from "./transport.js";

interface UsageWindow {
  /** Already a percentage, 0..100. */
  utilization: number;
  resets_at: string | null;
}

/** Response of the `get_usage` control request (what `/usage` shows). Verified on claude 2.1.x. */
export interface GetUsageResponse {
  subscription_type?: string;
  rate_limits_available?: boolean;
  rate_limits?: {
    five_hour?: UsageWindow | null;
    seven_day?: UsageWindow | null;
    seven_day_opus?: UsageWindow | null;
    seven_day_sonnet?: UsageWindow | null;
    [key: string]: UsageWindow | null | undefined;
  };
}

function toWindow(
  w: UsageWindow | null | undefined,
  windowMinutes: number,
  label: string,
): RateLimitWindow | undefined {
  if (!w || typeof w.utilization !== "number") return undefined;
  const resetsAt = w.resets_at ? Math.floor(Date.parse(w.resets_at) / 1000) : undefined;
  return {
    usedPercent: w.utilization,
    windowMinutes,
    resetsAt: resetsAt !== undefined && Number.isFinite(resetsAt) ? resetsAt : undefined,
    label,
  };
}

/** `five_hour` → primary, `seven_day` → secondary (same meters as Codex). */
export function mapClaudeUsage(resp: GetUsageResponse | undefined): RateLimits | undefined {
  if (!resp || resp.rate_limits_available === false) return undefined;
  const limits = resp.rate_limits;
  if (!limits) return undefined;
  const primary = toWindow(limits.five_hour, 300, "5h");
  const secondary = toWindow(limits.seven_day, 10_080, "weekly");
  const weeklySonnet = toWindow(limits.seven_day_sonnet, 10_080, "weekly-sonnet");
  if (!primary && !secondary && !weeklySonnet) return undefined;
  return { primary, secondary, weeklySonnet, planType: resp.subscription_type };
}

/** Spawn a short-lived `claude`, `initialize`, `get_usage`, close. `undefined` on any failure. */
export async function readClaudeRateLimits(options: {
  runtime: ProcessRuntime;
  command: string;
  env: NodeJS.ProcessEnv;
  cwd?: string | undefined;
  timeoutMs?: number | undefined;
}): Promise<RateLimits | undefined> {
  const args = [
    ...BASE_ARGS,
    "--setting-sources",
    "project",
    "--mcp-config",
    '{"mcpServers":{}}',
    "--strict-mcp-config",
  ];
  const transport = new ClaudeCliTransport(args, options);
  const timeoutMs = options.timeoutMs ?? 10_000;
  try {
    await transport.control("initialize", { hooks: {} }, timeoutMs).catch(() => undefined);
    return mapClaudeUsage(await transport.control<GetUsageResponse>("get_usage", {}, timeoutMs));
  } catch {
    return undefined;
  } finally {
    await transport.close();
  }
}
