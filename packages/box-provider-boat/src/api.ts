import { z } from "zod";

/**
 * A thin client for the parts of Boat's public API v1 the box provider uses. Every path, field and
 * header here was checked against Boat's OpenAPI spec (https://boat.dev/openapi.yaml, read
 * 2026-10-17) and docs (https://docs.boat.dev/api/v1.md). The API key goes only in the
 * Authorization header; errors carry Boat's status and error code, never request or response
 * bodies (host URLs carry a route token, file writes carry the box secret).
 */
export const BOAT_API_BASE = "https://boat.dev/api/v1";

/** Sandbox states (`Sandbox.state` in the spec). */
export const SandboxState = z.enum([
  "init",
  "provisioning",
  "provisioned",
  "cloning",
  "ready",
  "idle",
  "running",
  "archiving",
  "archived",
  "error",
  "cancelled",
]);
export type SandboxState = z.infer<typeof SandboxState>;

/** Machine sizes (`Sandbox.type`, `CreateSandboxRequest.type`, `ResumeRequest.type`). */
export const MachineType = z.enum(["small", "default", "large", "xlarge"]);
export type MachineType = z.infer<typeof MachineType>;

const Sandbox = z.object({
  id: z.string(),
  state: SandboxState,
  health: z.enum(["ok", "degraded"]).optional(),
  /** "what the sandbox was created with, or the size it was last resumed or forked onto". */
  type: MachineType.optional(),
});
const SandboxEnvelope = z.object({ sandbox: Sandbox });
const HostPort = z.object({ url: z.string().url() });
const CommandFinished = z.object({ exitCode: z.number().int().nullable(), timedOut: z.boolean() });
const ErrorEnvelope = z.object({ code: z.string().optional() }).loose();

export type BoatSandbox = z.infer<typeof Sandbox>;

export class BoatApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    readonly operation: string,
  ) {
    super(`Boat ${operation} failed: ${status}${code ? ` ${code}` : ""}`);
    this.name = "BoatApiError";
  }
}

export interface BoatApiOptions {
  apiKey: string;
  baseUrl?: string;
  /** Bill to an organization (`X-Boat-Org`), by id or name. */
  org?: string | undefined;
  fetch?: typeof fetch;
}

export class BoatApi {
  private readonly base: string;
  private readonly f: typeof fetch;

  constructor(private readonly opts: BoatApiOptions) {
    if (!opts.apiKey) throw new Error("BOAT_API_KEY is not set");
    this.base = (opts.baseUrl ?? BOAT_API_BASE).replace(/\/+$/, "");
    this.f = opts.fetch ?? fetch;
  }

  /** `POST /sandboxes` (operationId `create`); `Idempotency-Key` makes a retry return the same one. */
  async create(
    body: {
      from: string;
      type: MachineType;
      ttlSeconds: number | null;
      noEnv: true;
      monitoring: false;
    },
    idempotencyKey: string,
  ): Promise<BoatSandbox> {
    const r = await this.call("POST", "/sandboxes", "create", body, {
      "idempotency-key": idempotencyKey,
    });
    return SandboxEnvelope.parse(r).sandbox;
  }

  /** `GET /sandboxes/{id}`; null on 404 (deleted, or a cancelled create already reported). */
  async get(id: string): Promise<BoatSandbox | null> {
    try {
      return SandboxEnvelope.parse(await this.call("GET", this.p(id), "get")).sandbox;
    } catch (error) {
      if (error instanceof BoatApiError && error.status === 404) return null;
      throw error;
    }
  }

  /**
   * `POST /sandboxes/{id}/resume`. `type` moves it onto another size ("Omit to keep the sandbox's
   * current type"); only from stopped (`409 sandbox_running_stop_first` otherwise), refused with
   * `type_too_small` when its data won't fit the smaller disk and `403 machine_class_plan_required`
   * for `xlarge` without the $100 plan (https://docs.boat.dev/machines/change-size.md).
   */
  async resume(id: string, ttlSeconds: number | null, type?: MachineType): Promise<void> {
    await this.call("POST", `${this.p(id)}/resume`, "resume", {
      ttlSeconds,
      ...(type ? { type } : {}),
    });
  }

  /** `POST /sandboxes/{id}/stop`: snapshot, then archive. */
  async stop(id: string): Promise<void> {
    await this.call("POST", `${this.p(id)}/stop`, "stop", {});
  }

  /** `DELETE /sandboxes/{id}` with `X-Ascii-Confirm-Delete` equal to the id. Irreversible. */
  async delete(id: string): Promise<void> {
    await this.call("DELETE", this.p(id), "delete", undefined, { "x-ascii-confirm-delete": id });
  }

  /** `PATCH /sandboxes/{id}` `{ttlSeconds}`: the auto-stop deadline becomes now + ttl. */
  async setTtl(id: string, ttlSeconds: number | null): Promise<void> {
    await this.call("PATCH", this.p(id), "update", { ttlSeconds });
  }

  /** `PUT /sandboxes/{id}/files` (≤ 5 MiB, under /home/user or /tmp). */
  async writeFile(
    id: string,
    path: string,
    content: string,
    encoding: "utf8" | "base64" = "utf8",
  ): Promise<void> {
    await this.call("PUT", `${this.p(id)}/files`, "writeFile", { path, content, encoding });
  }

  /** `POST /sandboxes/{id}/commands`, synchronous. Runs as `user`. */
  async command(
    id: string,
    command: string,
    timeoutSeconds = 60,
  ): Promise<{ exitCode: number | null; timedOut: boolean }> {
    // The HTTP deadline outlasts the command's own: a long command answers late, not aborted.
    const r = await this.call(
      "POST",
      `${this.p(id)}/commands`,
      "command",
      { command, timeoutSeconds },
      {},
      Math.max(90_000, timeoutSeconds * 1000 + 15_000),
    );
    return CommandFinished.parse(r);
  }

  /** `POST /sandboxes/{id}/host`: a stable, token-gated HTTPS route to a port. Idempotent. */
  async host(id: string, port: number, localhost: boolean): Promise<string> {
    const r = await this.call("POST", `${this.p(id)}/host`, "hostPort", { port, localhost });
    return HostPort.parse(r).url;
  }

  private p(id: string): string {
    if (!/^bx_[a-z0-9]+$/.test(id)) throw new Error("not a Boat sandbox id");
    return `/sandboxes/${id}`;
  }

  private async call(
    method: string,
    path: string,
    operation: string,
    body?: unknown,
    headers: Record<string, string> = {},
    timeoutMs = 90_000,
  ): Promise<unknown> {
    const res = await this.f(`${this.base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.opts.apiKey}`,
        accept: "application/json",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(this.opts.org ? { "x-boat-org": this.opts.org } : {}),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let parsed: unknown = undefined;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      parsed = undefined;
    }
    if (!res.ok) {
      const env = ErrorEnvelope.safeParse(parsed);
      throw new BoatApiError(res.status, env.success ? env.data.code : undefined, operation);
    }
    return parsed;
  }
}
