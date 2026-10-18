import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { StartTaskSchema, type TaskStatus } from "@rift/vault";
import { type RunnerDeps, runRead } from "./runner.js";

/**
 * The browser runner's HTTP API inside its VM (ADR-0025), reached by the worker through the box
 * provider's endpoint with the VM's own token (`Authorization` or `X-Rift-Box-Token`, as the box
 * agent). One VM runs a family's queued reads one after another and is destroyed after them, so
 * the runner holds one task at a time (a new one only once the last has ended):
 * - `POST /tasks` starts a read (`StartTask`); there is no route that takes a script, a selector
 *   or a URL to visit.
 * - `GET /tasks/:id` is its status: running, waiting for a login check, done with items, or failed
 *   with a code. Already redacted.
 * - `DELETE /tasks/:id` cancels it.
 */
export interface RunnerServerOptions extends RunnerDeps {
  token: string;
}

const MAX_BODY = 16 * 1024;

function send(res: ServerResponse, status: number, json: unknown): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(json));
}

async function body(req: IncomingMessage): Promise<string> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new Error("too_large");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function authorised(req: IncomingMessage, token: string): boolean {
  const auth = req.headers.authorization ?? "";
  const given =
    (auth.startsWith("Bearer ") ? auth.slice(7) : "") ||
    String(req.headers["x-rift-box-token"] ?? "");
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createRunnerServer(opts: RunnerServerOptions): Server {
  interface Run {
    id: string;
    status: TaskStatus;
    abort: AbortController;
  }
  const state: { current: Run | null } = { current: null };

  return createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://runner").pathname;
    void (async () => {
      if (!authorised(req, opts.token)) return send(res, 401, { error: "token" });
      if (req.method === "GET" && path === "/health") return send(res, 200, { ok: true });
      if (req.method === "POST" && path === "/tasks") {
        let task;
        try {
          task = StartTaskSchema.parse(JSON.parse(await body(req)));
        } catch {
          return send(res, 400, { error: "invalid" });
        }
        const current = state.current;
        // One read at a time; a family's next read starts once the last one ended (ADR-0025).
        const ended = current?.status.state === "done" || current?.status.state === "failed";
        if (current && current.id !== task.taskId && !ended)
          return send(res, 409, { error: "busy" });
        if (current && current.id === task.taskId) return send(res, 202, current.status);
        const abort = new AbortController();
        const run: Run = {
          id: task.taskId,
          status: { taskId: task.taskId, state: "running" },
          abort,
        };
        state.current = run;
        void runRead(task, opts, (s) => (run.status = s), abort.signal);
        return send(res, 202, run.status);
      }
      const m = /^\/tasks\/([0-9a-f-]{36})$/.exec(path);
      const run = state.current;
      if (m && run && run.id === m[1]) {
        if (req.method === "GET") return send(res, 200, run.status);
        if (req.method === "DELETE") {
          run.abort.abort();
          return send(res, 202, run.status);
        }
      }
      send(res, 404, { error: "not_found" });
    })().catch(() => send(res, 500, { error: "internal" }));
  });
}
