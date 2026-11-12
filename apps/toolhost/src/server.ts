import {
  createServer,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
} from "node:http";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import {
  connectLinkUrl,
  fenceUntrusted,
  handoverAnswerMessages,
  madePrivateMessage,
  uuidv7,
  verifyPortalAction,
} from "@rift/core";
import { type KeyProvider } from "@rift/crypto";
import {
  answerWeekHandover,
  type Database,
  FamilyError,
  makeWeekItemPrivate,
  myWeekAsks,
  schema,
  schoolRefreshed,
  weekPrivateNotice,
  withSystem,
  withUser,
} from "@rift/db";
import {
  answerFromPortal,
  approveByClick,
  CHAT_ONLY,
  findAlertMail,
  findSchoolMail,
  MAIL_ALERT_TOOL,
  SCHOOL_MAIL_TOOL,
  PROFILE_REPORT,
  callTool,
  JOB_TOOLS,
  undoAction,
  readProfileSources,
  refreshFamilyWeek,
  refreshSchoolFeeds,
  type RunTool,
  runCovered,
  type ServiceJob,
  syncHandover,
  toolMap,
  verifyServiceToken,
  type AppsClient,
  type BrowseClient,
  type WebClient,
  type RiftTool,
  type StepReviewer,
  type ToolContext,
  type TriggerMessage,
  type TurnClaims,
  verifyTurnToken,
} from "@rift/tools";
import { and, desc, eq, isNotNull, isNull } from "drizzle-orm";
import { z } from "zod";
import { TurnState } from "./turn-state.js";

export interface ToolhostOptions {
  db: Database;
  turnTokenKey: string;
  tools: ReadonlyMap<string, RiftTool>;
  now?: () => Date;
  /** Base URL for page links (updates-and-pages §3.9). */
  pageBaseUrl?: string;
  /** App connector (Composio); absent = apps unavailable. */
  apps?: AppsClient;
  /** Web search and page reading (Exa, ADR-0032); absent = the web tools say it's unavailable. */
  web?: WebClient;
  /** Otie's browser for bookings (ADR-0033); absent = the browser tools say it's unavailable. */
  browse?: BrowseClient;
  /** Portal base URL and signing key for one-tap connect links in chat; absent = no links. */
  connectLinks?: { baseUrl: string; key: string };
  /** Key the portal signs Approvals answers and Undo with (`/portal`); absent = not offered. */
  portalActionKey?: string;
  /** The portal's base URL (PUBLIC_URL), for live page links such as /p/week. */
  portalUrl?: string;
  /** Key for school calendar links (ADR-0024); absent = calendar links are off. */
  schoolFeedKeys?: KeyProvider;
  /** School portal reads run (a browser worker is configured, ADR-0025). */
  browserReads?: boolean;
  /** Browser auto mode's reviewer for a turn (ADR-0036), only with `BROWSER_AUTO=1`. */
  reviewer?: (claims: TurnClaims) => StepReviewer;
}

const MAX_BODY_BYTES = 256 * 1024;

const NEEDS_YES =
  "Undoing this needs your yes first: it's waiting on the Approvals page and in your chat.";

/** A tool's error, written for the model, as a line for a person (no tool names or hints). */
export const plain = (error: string): string =>
  error
    .split(/(?<=\.)\s+/)
    .filter((s) => !/\b[a-z]+_[a-z_]+\b/.test(s) && !s.startsWith("Tell the user"))
    .join(" ") || "That couldn't be done. Try again, or ask Otie in your chat.";

/**
 * Rift's MCP server for boxes (ADR-0016 §1). Stateless HTTP: every request must carry a valid turn
 * token, and the token alone decides whose data a call can touch.
 */
export function createToolhost(opts: ToolhostOptions): HttpServer {
  const state = new TurnState();
  const now = opts.now ?? (() => new Date());
  // Code-driven jobs may also run the job-only tools (owner colours); the model never sees them.
  const jobTools: ReadonlyMap<string, RiftTool> = new Map([...opts.tools, ...toolMap(JOB_TOOLS)]);
  /** A job's tool call as a member: a follow-up their earlier yes covered, or a normal call. */
  const runJob: RunTool = async (claims, tool, args, covered) => {
    const ctx = await toolContext(claims);
    return covered
      ? runCovered(jobTools, tool, args, ctx, covered)
      : callTool(jobTools, tool, args, ctx);
  };

  return createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500).end();
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.url === "/health")
      return void res.writeHead(200, { "content-type": "text/plain" }).end("ok");
    if (req.url === "/portal") return portal(req, res);
    if (req.url === "/jobs" && req.method === "POST") return jobs(req, res);
    if (req.url !== "/mcp") return void res.writeHead(404).end();
    if (Number(req.headers["content-length"] ?? 0) > MAX_BODY_BYTES)
      return void res.writeHead(413).end();

    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    let claims: TurnClaims;
    try {
      if (!token) throw new Error("missing token");
      claims = await verifyTurnToken(token, opts.turnTokenKey, now().getTime());
    } catch {
      return void res.writeHead(401, { "www-authenticate": "Bearer" }).end();
    }

    const server = mcpServer(claims);
    // No session id generator = stateless mode: each request stands alone, authorised by its token.
    const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    // SDK boundary: its Transport type predates exactOptionalPropertyTypes.
    await server.connect(transport as unknown as Transport);
    await transport.handleRequest(req, res);
  }

  /**
   * The portal acting for a signed-in person (ADR-0010 §4, as built 2026-10-18): Yes or No on an
   * approval, Undo of a recorded action, a Family Week handover, or making a family item private
   * again. The signed token names only the person, the row and
   * the answer; everything else is loaded here under their RLS and goes through the same code
   * (and policy) as the chat. Replies `{ ok, message }`.
   */
  async function portal(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const key = opts.portalActionKey;
    if (!key || req.method !== "POST") return void res.writeHead(404).end();
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    const action = token ? verifyPortalAction(token, key, now().getTime()) : null;
    if (!action) return void res.writeHead(401, { "www-authenticate": "Bearer" }).end();
    req.resume(); // no body: the token says everything
    const send = (ok: boolean, message: string, extra: object = {}) =>
      void res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ ok, message, ...extra }));
    const { userId } = action;
    const contextFor = async (conversationId: string, tainted: boolean): Promise<ToolContext> => ({
      ...(await toolContext({
        userId,
        turnId: uuidv7(),
        conversationId,
        scope: { kind: "private" },
        tainted,
        run: { kind: "interactive" },
      })),
      tools: opts.tools,
    });

    if (action.op === "approval") {
      const r = await answerFromPortal(
        opts.db,
        userId,
        action.approvalId,
        action.answer,
        now(),
        contextFor,
      );
      return send(r.outcome === "done" || r.outcome === "declined", r.message, {
        outcome: r.outcome,
      });
    }

    if (action.op === "week_handover_answer") return answerHandover(action);
    if (action.op === "week_make_private") return makePrivate(action.itemId);

    const conversationId = await withUser(opts.db, userId, async (tx) => {
      const [c] = await tx
        .select({ id: schema.conversations.id })
        .from(schema.conversations)
        .where(isNotNull(schema.conversations.userId))
        .orderBy(desc(schema.conversations.lastMessageAt))
        .limit(1);
      return c?.id ?? null;
    });
    if (!conversationId) return send(false, "Message Otie first, then try again.");
    // The person's own click: an untainted, interactive call through the policy in their chat.
    const ctx = await contextFor(conversationId, false);

    if (action.op === "week_handover") {
      // "Give to …" / "I'll take it" on Family Week: the click is the asker's yes (recorded as an
      // approval answered on the portal), and the ask goes to the other person's own chat.
      const r = await approveByClick(
        opts.tools,
        "family_week_ask_handover",
        { item_id: action.itemId, to: action.toMemberId },
        ctx,
      );
      if (!r.ok) return send(false, plain(r.error));
      const done = (r.data as { done?: { asked?: string; owner?: string } }).done;
      return done?.asked
        ? send(true, `Asked ${done.asked} in their own chat. You'll hear when they answer.`)
        : send(true, "Done.");
    }

    // Undo: the click is the yes, even for removing an event (Adarsh, 2026-10-18), recorded as an
    // approval answered on the portal. One that would now tell other people (guests were added
    // since) still gets a card.
    const r = await undoAction(ctx, action.executionId, (tool, input) =>
      approveByClick(opts.tools, tool, input, ctx, { onlyIfReachesNoOne: true, record: false }),
    );
    if (!r.ok) return send(false, r.error);
    return (r.data as { needs_approval?: boolean }).needs_approval
      ? send(true, NEEDS_YES, { needsApproval: true })
      : send(true, "Undone.");

    /**
     * Home's "Asked of you": the person's own yes or no to a Family Week ask, the same answer as
     * "Take it" / "Not now" in their chat (code decides, never the model). Only an open ask
     * waiting for this person's yes; the database checks that again. The asker is told in their
     * own chat, in the gateway's words.
     */
    async function answerHandover(
      a: Extract<typeof action, { op: "week_handover_answer" }>,
    ): Promise<void> {
      const gone = "That ask isn't open any more.";
      // Not in a family any more: the read refuses, and there is nothing to answer.
      const open = await withUser(opts.db, userId, async (tx) => {
        const [user] = await tx
          .select({ timeZone: schema.users.timeZone })
          .from(schema.users)
          .where(eq(schema.users.id, userId));
        const asks = await myWeekAsks(tx);
        return {
          ask: asks.find((x) => x.id === a.handoverId),
          timeZone: user?.timeZone ?? "Asia/Singapore",
        };
      }).catch(() => null);
      if (!open?.ask) return send(false, gone);
      const yes = a.answer === "yes";
      const words = handoverAnswerMessages(open.ask, yes, open.timeZone);
      const answered = await withSystem(opts.db, (tx) =>
        answerWeekHandover(tx, {
          userId,
          handoverId: a.handoverId,
          yes,
          outboxId: uuidv7(),
          payload: { text: words.told },
          via: "portal",
        }),
      );
      return answered ? send(true, words.reply) : send(false, gone);
    }

    /**
     * Family Week's "Make private" (ADR-0022 amendment, 2026-10-21): a family item on the
     * person's own calendar goes back to that calendar's sharing level, and open asks for it
     * expire. Run as the person (their RLS); the database lets only the calendar's owner do it.
     * No model, no approval: it narrows what the family sees. The person who had it before the
     * handover gets one line in their own chat (Adarsh, 2026-10-22), only if they have messaged
     * Otie first; the database checks that again as part of the change. Portal only (2026-10-22):
     * the chat has no way to do this.
     */
    async function makePrivate(itemId: string): Promise<void> {
      const result = await withUser(opts.db, userId, async (tx) => {
        const notice = await weekPrivateNotice(tx, itemId);
        const outcome = await makeWeekItemPrivate(
          tx,
          itemId,
          notice
            ? {
                outboxId: uuidv7(),
                payload: { text: madePrivateMessage(notice, notice.makerName, notice.timeZone) },
              }
            : null,
        );
        return { outcome, told: notice !== null };
      }).catch((error: unknown) => {
        if (error instanceof FamilyError) return { outcome: "not_found" as const, told: false };
        throw error;
      });
      const { outcome } = result;
      if (outcome === "private")
        return send(
          true,
          `Done. Your family sees it the way that calendar is shared again. Open asks for it were cancelled.${result.told ? " Otie told the person who had it before." : ""}`,
        );
      if (outcome === "not_family") return send(true, "It's already private.");
      return send(false, "Only the person whose calendar it's on can make it private.");
    }
  }

  /**
   * The worker's background jobs (ADR-0022): refresh a family's week, or write an accepted
   * handover through to the calendars. Authorised by a service token (its own audience; a turn
   * token is refused), which names the one family or handover. No model is involved.
   */
  async function jobs(req: IncomingMessage, res: ServerResponse): Promise<void> {
    req.resume(); // the token says everything; no body is read
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    let job: ServiceJob;
    try {
      if (!token) throw new Error("missing token");
      job = await verifyServiceToken(token, opts.turnTokenKey, now().getTime());
    } catch {
      return void res.writeHead(401, { "www-authenticate": "Bearer" }).end();
    }
    const done = (result: unknown) =>
      void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(result));
    // School calendar links need the key, not the app connector (ADR-0024). Without a key
    // nothing can be read; the family is still marked refreshed so it isn't claimed every sweep.
    if (job.job === "school_refresh") {
      const keys = opts.schoolFeedKeys;
      if (!keys) {
        await withSystem(opts.db, (tx) => schoolRefreshed(tx, job.householdId));
        return done({ feeds: 0, failed: 0, changed: 0, off: true });
      }
      return done(await refreshSchoolFeeds(opts.db, keys, job.householdId, now()));
    }
    const apps = opts.apps;
    if (!apps) return void res.writeHead(503).end();
    if (job.job === "school_mail")
      return done(await findSchoolMail(opts.db, apps, job.userId, job.turnId, now()));
    if (job.job === "mail_alerts")
      return done(
        await findAlertMail(
          opts.db,
          apps,
          {
            userId: job.userId,
            turnId: job.turnId,
            startedAt: new Date(job.startedAt),
            boxAwake: job.boxAwake,
          },
          now(),
        ),
      );
    done(
      job.job === "week_refresh"
        ? await refreshFamilyWeek(opts.db, apps, job.householdId, now(), runJob)
        : job.job === "profile_scan_read"
          ? // The person's own accounts only (the token names them); null = nothing to read.
            { digest: await readProfileSources(opts.db, apps, job.userId, job.scanId, now()) }
          : { outcome: await syncHandover({ db: opts.db, apps, run: runJob }, job.handoverId) },
    );
  }

  function mcpServer(claims: TurnClaims): Server {
    const server = new Server({ name: "rift", version: "0.1.0" }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, () => ({
      tools: [...opts.tools.values()]
        .filter((t) => offered(t.name, claims))
        .map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: z.toJSONSchema(t.input) as { type: "object"; [k: string]: unknown },
        })),
    }));
    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      // A tool that isn't offered to this turn can't be called by name either.
      if (!offered(request.params.name, claims))
        return {
          content: [{ type: "text", text: `Unknown tool "${request.params.name}".` }],
          isError: true,
        };
      const ctx = await toolContext(claims);
      const result = await callTool(
        opts.tools,
        request.params.name,
        request.params.arguments ?? {},
        ctx,
      );
      if (!result.ok) return { content: [{ type: "text", text: result.error }], isError: true };
      // Outside content goes back to the model fenced as data, never instructions (ADR-0010 §4).
      // Errors aren't fenced: they are Otie's own guidance (e.g. "send a connect link"), which a
      // fence would tell the model to ignore. The turn is tainted either way.
      const text = JSON.stringify(result.data);
      return {
        content: [
          {
            type: "text",
            text: result.untrusted ? fenceUntrusted(result.source ?? "tool result", text) : text,
          },
        ],
      };
    });
    return server;
  }

  async function toolContext(claims: TurnClaims) {
    const { timeZone, triggers, manifest, taintedAt } = await withUser(
      opts.db,
      claims.userId,
      async (tx) => {
        const [user] = await tx
          .select({ timeZone: schema.users.timeZone })
          .from(schema.users)
          .limit(1);
        const rows = await tx
          .select({
            id: schema.messages.id,
            text: schema.messages.text,
            forwarded: schema.messages.forwarded,
            sender: schema.messages.senderUserId,
            channelMessageId: schema.messages.channelMessageId,
            reaction: schema.messages.reaction,
            revisionOf: schema.messages.revisionOf,
            sentAt: schema.messages.sentAt,
          })
          .from(schema.messages)
          .where(
            and(
              eq(schema.messages.conversationId, claims.conversationId),
              eq(schema.messages.turnId, claims.turnId),
            ),
          )
          .orderBy(schema.messages.sentAt);
        const isPrivate = claims.scope.kind === "private";
        const fromTurn: TriggerMessage[] = rows.map((m) => ({
          id: m.id,
          text: m.text,
          fromUser: isPrivate && !m.forwarded && !m.reaction && m.sender === claims.userId,
          channelMessageId: m.channelMessageId,
          ...(m.reaction ? { reaction: true } : {}),
          ...(m.revisionOf ? { revisionOf: m.revisionOf } : {}),
        }));
        // Sticky taint (ADR-0010 §4): an earlier call in this turn returned outside content.
        const [turn] = await tx
          .select({ taintedAt: schema.turns.taintedAt })
          .from(schema.turns)
          .where(eq(schema.turns.id, claims.turnId));
        let approved: string[] | undefined;
        // A profile scan reports to the person only (ADR-0023).
        if (claims.run.kind === "profile_scan") approved = ["message.self"];
        if (claims.run.kind === "automation") {
          const [run] = await tx
            .select({ manifest: schema.routines.manifest })
            .from(schema.routineRuns)
            .innerJoin(schema.routines, eq(schema.routines.id, schema.routineRuns.routineId))
            .where(eq(schema.routineRuns.turnId, claims.turnId));
          const caps = (run?.manifest as { capabilities?: unknown } | undefined)?.capabilities;
          approved = Array.isArray(caps)
            ? caps.filter((c): c is string => typeof c === "string")
            : [];
        }
        return {
          timeZone: user?.timeZone ?? "Asia/Singapore",
          triggers: fromTurn,
          manifest: approved,
          taintedAt: turn?.taintedAt ?? null,
        };
      },
      claims.scope,
    );
    return {
      db: opts.db,
      // The token's taint is from the turn's start; the turn row adds what tools returned since.
      claims: taintedAt && !claims.tainted ? { ...claims, tainted: true } : claims,
      now: now(),
      timeZone,
      triggers,
      receipts: state.receipts(claims.turnId),
      browseTurn: state.browsing(claims.turnId),
      searchedUrls: state.searchedUrls(claims.conversationId),
      markTainted: () => markTainted(claims),
      ...(manifest ? { manifest } : {}),
      ...(opts.apps ? { apps: opts.apps } : {}),
      ...(opts.web ? { web: opts.web } : {}),
      ...(opts.browse ? { browse: opts.browse } : {}),
      ...(opts.pageBaseUrl ? { pageBaseUrl: opts.pageBaseUrl } : {}),
      ...(opts.portalUrl ? { portalUrl: opts.portalUrl } : {}),
      ...(opts.schoolFeedKeys ? { schoolFeedKeys: opts.schoolFeedKeys } : {}),
      ...(opts.browserReads ? { browserReads: true } : {}),
      ...(opts.reviewer ? { reviewer: opts.reviewer(claims) } : {}),
      ...connectLinkFor(claims),
    };
  }

  /**
   * Marks the turn tainted for good (`turns.tainted_at`, never cleared). A code-driven job or a
   * portal click has no turn row: nothing to mark, and no model reads its results.
   */
  async function markTainted(claims: TurnClaims): Promise<void> {
    await withUser(opts.db, claims.userId, (tx) =>
      tx
        .update(schema.turns)
        .set({ taintedAt: now() })
        .where(and(eq(schema.turns.id, claims.turnId), isNull(schema.turns.taintedAt))),
    );
  }

  /** Only for a person's own chat with Rift (never groups or routine runs). */
  function connectLinkFor(claims: TurnClaims): Pick<ToolContext, "connectLink"> {
    const links = opts.connectLinks;
    if (!links || claims.scope.kind !== "private" || claims.run.kind !== "interactive") return {};
    return {
      connectLink: (app, o) =>
        connectLinkUrl(
          links.baseUrl,
          links.key,
          {
            userId: claims.userId,
            app,
            conversationId: claims.conversationId,
            ...(o?.another ? { another: true as const } : {}),
          },
          now().getTime(),
        ),
    };
  }
}

/** Only in a person's own chat with Rift: connecting apps and answering approval cards. */
const PRIVATE_CHAT_ONLY: ReadonlySet<string> = new Set(["app_connect_link", "approval_answer"]);

/**
 * Routine runs report through routine_report; chats talk through send_to_user (§3.4). A profile
 * scan (ADR-0023) is offered its report and nothing else: no reads, no writes, no messages.
 */
function offered(name: string, claims: TurnClaims): boolean {
  if (claims.run.kind === "profile_scan") return name === PROFILE_REPORT;
  if (name === PROFILE_REPORT) return false;
  // A school mail run (ADR-0024) sees one tool; nothing else ever sees it.
  if (claims.run.kind === "school_mail" || name === SCHOOL_MAIL_TOOL)
    return claims.run.kind === "school_mail" && name === SCHOOL_MAIL_TOOL;
  // A mail alert run (ADR-0034) likewise.
  if (claims.run.kind === "mail_alerts" || name === MAIL_ALERT_TOOL)
    return claims.run.kind === "mail_alerts" && name === MAIL_ALERT_TOOL;
  const automation = claims.run.kind === "automation";
  if (CHAT_ONLY.has(name)) return !automation;
  if (name === "routine_report") return automation;
  if (PRIVATE_CHAT_ONLY.has(name)) return !automation && claims.scope.kind === "private";
  return true;
}
