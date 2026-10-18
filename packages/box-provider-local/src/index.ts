import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { mkdir, open, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { isAbsolute, join } from "node:path";
import type { BoxAccess, BoxHandle, BoxProvider, BoxSpec, BoxState } from "@rift/box-manager";

/**
 * Development substrate (BOX_MODE=local): each box is one box agent process on this machine,
 * started detached so it outlives whichever service (portal or worker) woke it, with its own
 * port, HOME and workspace under `<root>/<box id>/`. Members' sign-ins live in that workspace
 * (`accounts/<user id>/.claude`, `.codex`), so two households on one laptop never share one.
 * Not an isolation boundary: everything runs as the developer's OS user.
 */
export interface LocalBoxProviderOptions {
  /** Absolute folder holding one folder per box, e.g. `<repo>/.box-dev/boxes`. */
  root: string;
  /** Absolute path of the built box agent, `apps/box/dist/main.js`. */
  agentEntry: string;
  /** Ports to give boxes, inclusive. Keep clear of the dev stack (3000, 4700, 4800, 4900). */
  ports: { from: number; to: number };
  /** Node binary; defaults to the one running this process. */
  node?: string;
  /** Inherited by box agents (only these; never provider keys or CLAUDE_CONFIG_DIR). */
  inheritEnv?: readonly string[];
  /** Test seam. */
  env?: NodeJS.ProcessEnv;
}

interface AgentFile {
  pid: number;
  port: number;
}

/** Plus voice-note transcription (ADR-0014): whisper.cpp and ffmpeg paths, model files. */
const DEFAULT_INHERIT = [
  "PATH",
  "LANG",
  "TZ",
  "TMPDIR",
  "WHISPER_BIN",
  "WHISPER_MODEL",
  "WHISPER_FALLBACK_MODEL",
  "WHISPER_THREADS",
  "FFMPEG_BIN",
];

export class LocalBoxProvider implements BoxProvider {
  readonly driver = "local";

  constructor(private readonly opts: LocalBoxProviderOptions) {
    if (!isAbsolute(opts.root) || !isAbsolute(opts.agentEntry))
      throw new Error("LocalBoxProvider: root and agentEntry must be absolute paths");
    if (opts.ports.from > opts.ports.to) throw new Error("LocalBoxProvider: empty port range");
  }

  async create(spec: BoxSpec): Promise<{ externalId: string }> {
    const externalId = `local-${spec.boxId}`;
    await this.start({ boxId: spec.boxId, externalId }, spec);
    return { externalId };
  }

  /** `spec.size` is ignored: a local box is a process on this machine and has no size. */
  async start(box: BoxHandle, spec: BoxSpec): Promise<void> {
    const dir = this.dir(box.boxId);
    await mkdir(join(dir, "workspace"), { recursive: true, mode: 0o700 });
    await mkdir(join(dir, "home"), { recursive: true, mode: 0o700 });
    await this.locked(dir, async () => {
      const current = await this.agent(box.boxId);
      if (current && alive(current.pid)) return;
      const port = current && (await portFree(current.port)) ? current.port : await this.freePort();
      const log = openSync(join(dir, "agent.log"), "a", 0o600);
      try {
        // detached + unref: the agent gets its own process group and keeps running when the
        // service that started it exits (https://nodejs.org/api/child_process.html#optionsdetached).
        const child = spawn(this.opts.node ?? process.execPath, [this.opts.agentEntry], {
          cwd: dir,
          detached: true,
          stdio: ["ignore", log, log],
          env: this.childEnv(dir, port, spec.agentToken),
        });
        child.unref();
        if (!child.pid) throw new Error("box agent did not start");
        await writeFile(join(dir, "agent.json"), JSON.stringify({ pid: child.pid, port }), {
          mode: 0o600,
        });
      } finally {
        closeSync(log);
      }
      // Hold the lock until the agent has the port, so the next box never picks it.
      for (let i = 0; i < 100 && (await portFree(port)); i++)
        await new Promise((r) => setTimeout(r, 50));
    });
  }

  async stop(box: BoxHandle): Promise<void> {
    const agent = await this.agent(box.boxId);
    if (!agent || !alive(agent.pid)) return;
    try {
      process.kill(-agent.pid, "SIGTERM"); // the whole group: the agent and any running CLI
    } catch {
      process.kill(agent.pid, "SIGTERM");
    }
  }

  async destroy(box: BoxHandle): Promise<void> {
    await this.stop(box);
    await rm(this.dir(box.boxId), { recursive: true, force: true });
  }

  async status(box: BoxHandle): Promise<BoxState> {
    const exists = await stat(this.dir(box.boxId)).then(
      () => true,
      () => false,
    );
    if (!exists) return "missing";
    const agent = await this.agent(box.boxId);
    return agent && alive(agent.pid) ? "running" : "stopped";
  }

  async endpoint(box: BoxHandle): Promise<BoxAccess> {
    const agent = await this.agent(box.boxId);
    if (!agent) throw new Error("box agent has not been started");
    return {
      url: `http://127.0.0.1:${agent.port}`,
      workspaceRoot: join(this.dir(box.boxId), "workspace"),
    };
  }

  private dir(boxId: string): string {
    if (!/^[A-Za-z0-9-]+$/.test(boxId)) throw new Error("LocalBoxProvider: bad box id");
    return join(this.opts.root, boxId);
  }

  private async agent(boxId: string): Promise<AgentFile | null> {
    try {
      const parsed = JSON.parse(
        await readFile(join(this.dir(boxId), "agent.json"), "utf8"),
      ) as Partial<AgentFile>;
      return typeof parsed.pid === "number" && typeof parsed.port === "number"
        ? { pid: parsed.pid, port: parsed.port }
        : null;
    } catch {
      return null;
    }
  }

  private childEnv(dir: string, port: number, token: string): NodeJS.ProcessEnv {
    const source = this.opts.env ?? process.env;
    const env: NodeJS.ProcessEnv = {};
    for (const name of this.opts.inheritEnv ?? DEFAULT_INHERIT)
      if (source[name] !== undefined) env[name] = source[name];
    return {
      ...env,
      HOME: join(dir, "home"),
      PORT: String(port),
      BOX_AGENT_HOST: "127.0.0.1",
      BOX_AGENT_TOKEN: token,
      WORKSPACE_ROOT: join(dir, "workspace"),
    };
  }

  /** First free port in the range not already given to another box (running or not). */
  private async freePort(): Promise<number> {
    const taken = new Set<number>();
    const entries = await readdir(this.opts.root, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const agent = await this.agent(e.name).catch(() => null);
      if (agent) taken.add(agent.port);
    }
    for (let port = this.opts.ports.from; port <= this.opts.ports.to; port++)
      if (!taken.has(port) && (await portFree(port))) return port;
    throw new Error("LocalBoxProvider: no free port in the range");
  }

  /** Serialises starts of one box across processes (portal and worker) with an O_EXCL lock file. */
  private async locked(dir: string, fn: () => Promise<void>): Promise<void> {
    const lock = join(dir, "start.lock");
    for (let i = 0; ; i++) {
      try {
        const handle = await open(lock, "wx", 0o600);
        await handle.close();
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        const age =
          Date.now() -
          (await stat(lock).then(
            (s) => s.mtimeMs,
            () => Date.now(),
          ));
        if (age > 30_000)
          await rm(lock, { force: true }); // left by a crashed starter
        else if (i > 100)
          throw new Error("LocalBoxProvider: box start lock is held", { cause: error });
        else await new Promise((r) => setTimeout(r, 100));
      }
    }
    try {
      await fn();
    } finally {
      await rm(lock, { force: true });
    }
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
}
