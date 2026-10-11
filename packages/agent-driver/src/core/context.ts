/*
 * Derived from rocky-proxy `core/src/context.ts` (Apache-2.0).
 * Copyright 2026 General Action, Inc. and rocky-proxy contributors.
 * Modified for Rift: formatting only.
 * Licensed under the Apache License, Version 2.0; see LICENSE in this package.
 */

/** How full the current conversation's context window is (latest request's input side). */
export interface ContextWindow {
  usedTokens: number;
  maxTokens: number;
  /** `usedTokens / maxTokens` as 0..100. */
  usedPercent: number;
}

/** Standard Claude window; also a safe floor for models that don't report one. */
const DEFAULT_WINDOW = 200_000;

/** Model id → window size, used only when the provider doesn't report a window. */
const WINDOW_TABLE: Array<[RegExp, number]> = [[/gpt-?5|codex|o3|o4-mini/i, 272_000]];

export function modelContextWindow(model?: string, fallback = DEFAULT_WINDOW): number {
  if (model) {
    for (const [re, size] of WINDOW_TABLE) {
      if (re.test(model)) return size;
    }
  }
  return fallback;
}

/** Returns `undefined` for non-positive token counts so callers can emit unconditionally. */
export function buildContextWindow(
  usedTokens: number,
  opts: { model?: string | undefined; reportedWindow?: number | null | undefined } = {},
): ContextWindow | undefined {
  if (!Number.isFinite(usedTokens) || usedTokens <= 0) return undefined;
  const maxTokens =
    opts.reportedWindow && opts.reportedWindow > 0
      ? opts.reportedWindow
      : modelContextWindow(opts.model);
  if (maxTokens <= 0) return undefined;
  return {
    usedTokens,
    maxTokens,
    usedPercent: Math.min(100, Math.round((usedTokens / maxTokens) * 100)),
  };
}
