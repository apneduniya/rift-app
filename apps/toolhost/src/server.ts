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
import { connectLinkUrl } from "@rift/core";
import { type Database, schema, withUser } from "@rift/db";
import {
  CHAT_ONLY,
  callTool,
  refreshFamilyWeek,
  type ServiceJob,
  syncHandover,
  verifyServiceToken,
  type AppsClient,
  type RiftTool,
  type ToolContext,
  type TriggerMessage,
  type TurnClaims,
  verifyTurnToken,
} from "@rift/tools";
import { and, eq } from "drizzle-orm";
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
  /** Portal base URL and signing key for one-tap connect links in chat; absent = no links. */
  connectLinks?: { baseUrl: string; key: string };
  /** The portal's base URL (PUBLIC_URL), for live page links such as /p/week. */
  portalUrl?: string;
}

const MAX_BODY_BYTES = 256 * 1024;

/**
 * Rift's MCP server for boxes (ADR-0016 §1). Stateless HTTP: every request must carry a valid turn
 * token, and the token alone decides whose data a call can touch.
 */
export function createToolhost(opts: ToolhostOptions): HttpServer {
  const state = new TurnState();
  const now = opts.now ?? (() => new Date());

  return createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500).end();
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.url === "/health")
      return void res.writeHead(200, { "content-type": "text/plain" }).end("ok");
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
    const apps = opts.apps;
    if (!apps) return void res.writeHead(503).end();
    const result =
      job.job === "week_refresh"
        ? await refreshFamilyWeek(opts.db, apps, job.householdId, now())
        : {
            outcome: await syncHandover(
              {
                db: opts.db,
                apps,
                run: async (claims, tool, args) =>
                  callTool(opts.tools, tool, args, await toolContext(claims)),
              },
              job.handoverId,
            ),
          };
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(result));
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
      const ctx = await toolContext(claims);
      const result = await callTool(
        opts.tools,
        request.params.name,
        request.params.arguments ?? {},
        ctx,
      );
      return result.ok
        ? { content: [{ type: "text", text: JSON.stringify(result.data) }] }
        : { content: [{ type: "text", text: result.error }], isError: true };
    });
    return server;
  }

  async function toolContext(claims: TurnClaims) {
    const { timeZone, triggers, manifest } = await withUser(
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
        let approved: string[] | undefined;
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
        };
      },
      claims.scope,
    );
    return {
      db: opts.db,
      claims,
      now: now(),
      timeZone,
      triggers,
      receipts: state.receipts(claims.turnId),
      ...(manifest ? { manifest } : {}),
      ...(opts.apps ? { apps: opts.apps } : {}),
      ...(opts.pageBaseUrl ? { pageBaseUrl: opts.pageBaseUrl } : {}),
      ...(opts.portalUrl ? { portalUrl: opts.portalUrl } : {}),
      ...connectLinkFor(claims),
    };
  }

  /** Only for a person's own chat with Rift (never groups or routine runs). */
  function connectLinkFor(claims: TurnClaims): Pick<ToolContext, "connectLink"> {
    const links = opts.connectLinks;
    if (!links || claims.scope.kind !== "private" || claims.run.kind === "automation") return {};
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

/** Routine runs report through routine_report; chats talk through send_to_user (§3.4). */
function offered(name: string, claims: TurnClaims): boolean {
  const automation = claims.run.kind === "automation";
  if (CHAT_ONLY.has(name)) return !automation;
  if (name === "routine_report") return automation;
  if (PRIVATE_CHAT_ONLY.has(name)) return !automation && claims.scope.kind === "private";
  return true;
}
