import { timingSafeEqual } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { isAbsolute, relative, resolve } from "node:path";
import type { AgentDriver } from "@rift/agent-driver";
import { z } from "zod";

/**
 * The box agent (ADR-0016 §2): a tiny HTTP server inside the user's box that drives the unmodified
 * CLI through @rift/agent-driver. Only the box manager may call it (shared per-box secret). It never
 * reads, logs or returns credential files, and never logs prompts.
 */
export interface BoxAgentOptions {
  token: string;
  /** Turn working directories must be inside this folder (ADR-0016 §1a). */
  workspaceRoot: string;
  drivers: Partial<Record<"claude" | "codex", AgentDriver>>;
}

const Provider = z.enum(["claude", "codex"]);
const TurnBody = z.strictObject({
  provider: Provider,
  turnId: z.string().uuid(),
  prompt: z.string().min(1).max(200_000),
  mode: z.enum(["queue", "steer"]),
  cwd: z.string().min(1),
  resumeId: z.string().min(1).optional(),
  mcp: z.strictObject({ url: z.string().url(), turnToken: z.string().min(20) }),
  allowedTools: z.array(z.string().min(1)).max(100),
  maxTurns: z.number().int().min(1).max(50),
  wallClockMs: z
    .number()
    .int()
    .min(1_000)
    .max(15 * 60_000),
  model: z.string().min(1).optional(),
});
const MAX_BODY = 512 * 1024;

export function createBoxAgent(opts: BoxAgentOptions): Server {
  const expected = Buffer.from(opts.token);
  const root = resolve(opts.workspaceRoot);

  const authorised = (req: IncomingMessage): boolean => {
    const got = Buffer.from(/^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1] ?? "");
    return got.length === expected.length && timingSafeEqual(got, expected);
  };
  const insideWorkspace = (cwd: string): boolean => {
    const rel = relative(root, resolve(cwd));
    return isAbsolute(cwd) && rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
  };
  const driver = (p: unknown): AgentDriver | undefined => {
    const parsed = Provider.safeParse(p);
    return parsed.success ? opts.drivers[parsed.data] : undefined;
  };

  return createServer((req, res) => {
    route(req, res).catch(() => {
      if (!res.headersSent) json(res, 500, { error: "internal" });
      else res.end();
    });
  });

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!authorised(req)) return json(res, 401, { error: "unauthorised" });
    const url = new URL(req.url ?? "/", "http://box");
    const method = req.method ?? "GET";

    if (method === "GET" && url.pathname === "/health") {
      const out: Record<string, unknown> = {};
      for (const [name, d] of Object.entries(opts.drivers)) if (d) out[name] = await d.health();
      return json(res, 200, out);
    }
    if (method === "GET" && url.pathname === "/auth/status") {
      const d = driver(url.searchParams.get("provider"));
      return d
        ? json(res, 200, await d.authStatus())
        : json(res, 404, { error: "unknown provider" });
    }
    if (method !== "POST") return json(res, 404, { error: "not found" });
    const body = await readJson(req);

    if (url.pathname === "/auth/start") {
      const d = driver((body as { provider?: unknown }).provider);
      return d
        ? json(res, 200, await d.authStart())
        : json(res, 404, { error: "unknown provider" });
    }
    if (url.pathname === "/auth/code") {
      const code = z
        .strictObject({ provider: z.literal("claude"), code: z.string().min(4).max(400) })
        .safeParse(body);
      const d = opts.drivers.claude;
      if (!code.success || !d) return json(res, 400, { error: "bad request" });
      await d.authCode(code.data.code);
      return json(res, 200, { ok: true });
    }
    if (url.pathname === "/cancel") {
      const c = z.strictObject({ provider: Provider, turnId: z.string().uuid() }).safeParse(body);
      const d = c.success ? opts.drivers[c.data.provider] : undefined;
      if (!c.success || !d) return json(res, 400, { error: "bad request" });
      await d.cancel(c.data.turnId);
      return json(res, 200, { ok: true });
    }
    if (url.pathname === "/turn") {
      const t = TurnBody.safeParse(body);
      if (!t.success)
        return json(res, 400, {
          error: "bad request",
          issues: t.error.issues.map((i) => i.path.join(".")),
        });
      const d = opts.drivers[t.data.provider];
      if (!d) return json(res, 404, { error: "unknown provider" });
      if (!insideWorkspace(t.data.cwd))
        return json(res, 400, { error: "cwd must be inside the workspace" });
      const { provider: _provider, ...request } = t.data;
      await mkdir(request.cwd, { recursive: true, mode: 0o700 });
      // NDJSON: one event per line; the stream always ends with one `result` or `error`.
      res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store" });
      req.on("close", () => {
        if (!res.writableEnded) void d.cancel(request.turnId);
      });
      for await (const event of d.turn(request)) res.write(`${JSON.stringify(event)}\n`);
      return void res.end();
    }
    return json(res, 404, { error: "not found" });
  }
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new RangeError("body too large");
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return {};
  }
}
