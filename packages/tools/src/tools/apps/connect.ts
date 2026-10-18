import { z } from "zod";
import { fail, ok, type ToolContext } from "../../context.js";
import { riftTool } from "../../registry.js";
import { isGroupTurn, ownDescriptor, PRIVATE_ONLY } from "../common.js";
import {
  CALENDAR_TOOLKITS,
  MAIL_TOOLKITS,
  TEAMS_TOOLKITS,
  toolkitName,
  untrusted,
} from "./shared.js";

/** Apps a chat link can connect (the portal's catalog, apps/web/lib/apps.ts, has the same ids). */
const CONNECTABLE = {
  "google-calendar": { name: "Google Calendar", toolkit: "googlecalendar" },
  gmail: { name: "Gmail", toolkit: "gmail" },
  outlook: { name: "Outlook", toolkit: "outlook" },
  teams: { name: "Teams", toolkit: "microsoft_teams" },
  notion: { name: "Notion", toolkit: "notion" },
  todoist: { name: "Todoist", toolkit: "todoist" },
} as const;

export const appConnectLink = riftTool({
  name: "app_connect_link",
  description:
    "A one-tap link that connects one of the user's apps (Google Calendar, Gmail, Outlook mail and calendar, Teams, Notion, Todoist) to Otie. Set another when they want to add a second account of an app they already connected. Send the url with send_to_user in one short line; it works for 30 minutes. Rift tells them in this chat once it's connected.",
  input: z.strictObject({
    app: z.enum(Object.keys(CONNECTABLE) as [keyof typeof CONNECTABLE]),
    another: z
      .boolean()
      .optional()
      .describe("True to add another account (e.g. a work Gmail next to a personal one)"),
  }),
  policy: ownDescriptor("message.self"),
  async run(ctx: ToolContext, args) {
    if (isGroupTurn(ctx)) return fail(PRIVATE_ONLY);
    if (!ctx.connectLink) return fail("Connecting apps from chat isn't available right now.");
    const app = CONNECTABLE[args.app];
    if (!args.another && ctx.apps) {
      const have = await ctx.apps.accounts(ctx.claims.userId, [app.toolkit]);
      if (have.length > 0)
        return ok({
          app: app.name,
          already_connected: have.map((a) => a.label),
          hint: "If they want to add a different account, call again with another: true.",
        });
    }
    return ok({
      app: app.name,
      url: ctx.connectLink(args.app, args.another ? { another: true } : undefined),
      expires_in: "30 minutes",
    });
  },
});

/**
 * The user's connected mail, calendar and Teams accounts, by address: the labels other tools
 * take as `account`. The addresses come from the apps themselves (trusted enough to show; no
 * message content).
 */
export const appAccounts = riftTool({
  name: "app_accounts",
  description:
    "Which mail, calendar and Teams accounts the user has connected, by address, with what the family sees from each. Use the address as account in other tools.",
  input: z.strictObject({}),
  // Labels are the provider's account names and addresses: outside text (ADR-0010 as built).
  policy: untrusted("apps.read"),
  async run(ctx: ToolContext) {
    if (isGroupTurn(ctx)) return fail(PRIVATE_ONLY);
    if (!ctx.apps) return ok({ accounts: [] });
    const all = await ctx.apps.accounts(ctx.claims.userId, [
      ...new Set([...MAIL_TOOLKITS, ...CALENDAR_TOOLKITS, ...TEAMS_TOOLKITS]),
    ]);
    const byLabel = new Map<
      string,
      { account: string; provider: string; apps: string[]; family_sees: string }
    >();
    for (const a of all) {
      const row = byLabel.get(a.label) ?? {
        account: a.label,
        provider: a.provider === "google" ? "Google" : "Microsoft",
        apps: [],
        family_sees: a.sharing === "family_items" ? "family items" : "busy or free only",
      };
      row.apps.push(toolkitName(a.toolkit));
      byLabel.set(a.label, row);
    }
    return ok({ accounts: [...byLabel.values()] });
  },
});
