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
import { type Database, schema, withUser } from "@rift/db";
import {
  callTool,
  type RiftTool,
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

  function mcpServer(claims: TurnClaims): Server {
    const server = new Server({ name: "rift", version: "0.1.0" }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, () => ({
      tools: [...opts.tools.values()].map((t) => ({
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
    const { timeZone, triggers } = await withUser(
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
          })
          .from(schema.messages)
          .where(
            and(
              eq(schema.messages.conversationId, claims.conversationId),
              eq(schema.messages.turnId, claims.turnId),
            ),
          );
        const isPrivate = claims.scope.kind === "private";
        const fromTurn: TriggerMessage[] = rows.map((m) => ({
          id: m.id,
          text: m.text,
          fromUser: isPrivate && !m.forwarded && m.sender === claims.userId,
        }));
        return { timeZone: user?.timeZone ?? "Asia/Singapore", triggers: fromTurn };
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
    };
  }
}
