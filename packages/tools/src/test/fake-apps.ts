import type { AppAccount, AppResult, AppsClient } from "../context.js";

/** A recorded app call: which action, with what, on which account label. */
export interface AppCall {
  action: string;
  args: Record<string, unknown>;
  account: string | undefined;
}

export const GOOGLE: AppAccount[] = [
  {
    label: "priya@example.com",
    provider: "google",
    toolkit: "googlecalendar",
    sharing: "busy_free",
  },
  { label: "priya@example.com", provider: "google", toolkit: "gmail", sharing: "busy_free" },
];

export const MICROSOFT: AppAccount[] = [
  {
    label: "priya@work.example.org",
    provider: "microsoft",
    toolkit: "outlook",
    sharing: "family_items",
  },
  {
    label: "priya@work.example.org",
    provider: "microsoft",
    toolkit: "microsoft_teams",
    sharing: "family_items",
  },
];

/**
 * An AppsClient with fixed accounts and a handler per action; no Composio involved. Unhandled
 * actions fail like an app error would.
 */
export function fakeApps(
  accounts: readonly AppAccount[],
  handlers: Record<string, (args: Record<string, unknown>, account?: string) => AppResult> = {},
  calls: AppCall[] = [],
): AppsClient & { calls: AppCall[] } {
  return {
    calls,
    async accounts(_userId, toolkits) {
      return accounts.filter((a) => toolkits.includes(a.toolkit));
    },
    async execute(_userId, action, args, account) {
      calls.push({ action, args, account });
      const handler = handlers[action];
      return handler ? handler(args, account) : { ok: false, error: `no fake for ${action}` };
    },
  };
}

export const data = (d: unknown): AppResult => ({ ok: true, data: d });
