import type { UntrustedSource } from "@rift/core";
import type { KeyProvider } from "@rift/crypto";
import type { Database } from "@rift/db";
import type { RiftTool } from "./registry.js";
import type { TurnClaims } from "./turn-token.js";
import type { BrowseClient } from "./browse/client.js";
import type { BrowseTurn, StepReviewer } from "./browse/review.js";
import type { WebClient } from "./web/exa.js";

/** One connected account as the agent sees it: a label, never Composio's ids or tokens. */
export interface AppAccount {
  /** The account's address (or a stand-in until known): what the model passes as `account`. */
  label: string;
  provider: "google" | "microsoft";
  /** Composio toolkit slug, e.g. "gmail", "outlook". */
  toolkit: string;
  /** What the family sees from this account. */
  sharing: "family_items" | "busy_free";
  /**
   * Our connection's id (`connected_accounts.id`, never Composio's), when known: what profile
   * sources are keyed on, since the label changes once a stand-in's address is known.
   */
  id?: string;
}

export type AppResult =
  { ok: true; data: unknown } | { ok: false; error: string; notConnected?: boolean };

/**
 * Runs app actions for a user through the connector (Composio in the toolhost, ADR-0019). Keys,
 * tokens and Composio's account ids never reach the tool: accounts are chosen by label and mapped
 * to the connection server-side.
 */
export interface AppsClient {
  /**
   * The user's working connections for these toolkits, oldest first. `skip`: our row ids left
   * out before anything is read from them (a connection without its scope, OT-061).
   */
  accounts(
    userId: string,
    toolkits: readonly string[],
    skip?: ReadonlySet<string>,
  ): Promise<AppAccount[]>;
  /**
   * Runs `action` with the connection labelled `account` for the action's toolkit; without a
   * label, the most recently connected one.
   */
  execute(
    userId: string,
    action: string,
    args: Record<string, unknown>,
    account?: string,
  ): Promise<AppResult>;
  /**
   * The user's working connections of these toolkits that were granted without the scope they
   * exist for (OT-061). Nothing is changed: the worker marks them and tells the person in one
   * transaction, so a failure leaves them to be found again. Absent: not checked.
   */
  unscoped?(userId: string, toolkits: readonly string[]): Promise<UnscopedApp[]>;
}

/** A connection without its scope: our row id and its Composio toolkit. */
export interface UnscopedApp {
  id: string;
  toolkit: string;
}

/** A message from the user that triggered this turn; used for grounding checks (ADR-0008). */
export interface TriggerMessage {
  id: string;
  text: string;
  /** Sent by the verified user in a 1:1 chat (not a forward, not a group). */
  fromUser: boolean;
  /** The channel's id for it, so a group reply can quote it. */
  channelMessageId?: string;
  /** An emoji reaction rather than a message: nothing to quote or react to. */
  reaction?: boolean;
  /** The new text of an edited message: the channel id of the original it changed. */
  revisionOf?: string;
}

/** Everything a tool may know about the call. Built by the toolhost from a verified turn token. */
export interface ToolContext {
  db: Database;
  claims: TurnClaims;
  now: Date;
  /** The user's IANA time zone. */
  timeZone: string;
  triggers: readonly TriggerMessage[];
  /** Receipts collected this turn ("Saved: …"), appended by `send_to_user` (ADR-0008). */
  receipts: string[];
  /** Routine runs: the capabilities the user's routine was approved for (ADR-0010 §3). */
  manifest?: readonly string[];
  /** App connector; absent when no connector is configured. */
  apps?: AppsClient;
  /** Web search and page reading (ADR-0032); absent when no key is configured. */
  web?: WebClient;
  /**
   * Links Otie's recent `web_search`es in this chat returned, as {@link urlKey}s: a link from them
   * isn't one an injection built (OT-009). Kept per chat while it's active by the toolhost, so
   * "open the second one" in the next turn still counts. Absent: none count.
   */
  searchedUrls?: Set<string>;
  /** Otie's browser for bookings (ADR-0033); absent when browser VMs are off. */
  browse?: BrowseClient;
  /** Base URL for page links, e.g. https://p.rift.example.com (updates-and-pages §3.9). */
  pageBaseUrl?: string;
  /** The portal's base URL (PUBLIC_URL), for live pages people open signed in (`/p/week`). */
  portalUrl?: string;
  /** Key that seals school calendar links (ADR-0024); absent = calendar links are off. */
  schoolFeedKeys?: KeyProvider;
  /** A signed one-tap link to connect an app for this user and chat; absent = not available. */
  connectLink?: (app: string, opts?: { another?: boolean }) => string;
  /** The tool set of this call, so an approved action can run (set by `callTool`). */
  tools?: ReadonlyMap<string, RiftTool>;
  /**
   * The approval this run carries out, set only by `executeApproval` (a yes in chat or on the
   * portal). A tool may bind a follow-up the card named to it (a handover's calendar move).
   */
  approvalId?: string;
  /**
   * Records, durably, that outside content reaches the model in this turn (ADR-0010 §4, sticky
   * taint): every later call in the turn then has `claims.tainted`. Set by the toolhost; called by
   * `runTool` before a tool with untrusted output runs. Absent: nothing persists past this call.
   */
  markTainted?: () => Promise<void>;
  /**
   * The browsing reviewer on the person's own plan (ADR-0036 §4), set by the toolhost only when
   * `BROWSER_AUTO=1`. Absent: every gated browser step shows its card, as before.
   */
  reviewer?: StepReviewer;
  /** Browser auto mode's per-turn state (reviewer flags, click runs), kept by the toolhost. */
  browseTurn?: BrowseTurn;
  /** School portal reads run here (a browser worker is configured, ADR-0025). Unset: off. */
  browserReads?: boolean;
  /** How long `school_portal_read` waits for a quick read before answering (default 20 s). */
  browserWaitMs?: number;
}

/**
 * Tool results are written for the model: what happened, or what failed and what to try.
 * `untrusted`: set by `runTool` (never by a tool) when outside content may be in it; the toolhost
 * then fences it before it reaches the model.
 */
export type ToolResult =
  | {
      ok: true;
      data: unknown;
      untrusted?: true;
      /** What the fence says the outside content is (default "tool result"). */
      source?: UntrustedSource;
    }
  | { ok: false; error: string; untrusted?: true };

export const ok = (data: unknown): ToolResult => ({ ok: true, data });
export const fail = (error: string): ToolResult => ({ ok: false, error });
