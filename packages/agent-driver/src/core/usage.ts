/*
 * Derived from rocky-proxy `core/src/usage.ts` (Apache-2.0).
 * Copyright 2026 General Action, Inc. and rocky-proxy contributors.
 * Modified for Rift: dropped account (email) and MCP CRUD types; optional fields accept undefined.
 * Licensed under the Apache License, Version 2.0; see LICENSE in this package.
 */

/** Normalised token / cost usage. Fields are optional because providers differ. */
export interface Usage {
  inputTokens?: number | undefined;
  outputTokens?: number | undefined;
  cacheReadTokens?: number | undefined;
  cacheCreationTokens?: number | undefined;
  reasoningTokens?: number | undefined;
  totalTokens?: number | undefined;
  contextWindow?: number | undefined;
  /** Notional cost in USD as reported by Claude Code (not a charge to Rift). */
  costUsd?: number | undefined;
}

export interface RateLimitWindow {
  /** Percentage of this window consumed, 0..100. */
  usedPercent: number;
  /** Length of the rolling window in minutes (300 = 5 hours). */
  windowMinutes?: number | undefined;
  /** Epoch seconds at which the window resets, if known. */
  resetsAt?: number | undefined;
  /** Human label, e.g. '5h' or 'weekly'. */
  label?: string | undefined;
}

/** A snapshot of the user's plan limits. Same shape for Claude and Codex. */
export interface RateLimits {
  /** Shorter rolling window (typically 5 hours). */
  primary?: RateLimitWindow | undefined;
  /** Longer rolling window (typically weekly). */
  secondary?: RateLimitWindow | undefined;
  /** Claude's Sonnet-only weekly window, when exposed. */
  weeklySonnet?: RateLimitWindow | undefined;
  /** Pay-as-you-go credits, when the plan exposes them. */
  credits?: { hasCredits: boolean; unlimited: boolean; balance?: string | undefined } | undefined;
  /** Plan tier, e.g. 'pro' | 'max' | 'plus'. */
  planType?: string | undefined;
  /** 'rejected' means the plan's limit was hit (Claude's rate-limit event; Codex's usage-limit error). */
  status?: "allowed" | "allowed_warning" | "rejected" | undefined;
}
