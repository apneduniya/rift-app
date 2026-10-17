import { type BoxEndpoint, boxHeaders, boxUrl } from "./endpoint.js";

/**
 * The box agent's media API (ADR-0014 as built), for the gateway: hand an attachment to the
 * household box and have a voice note transcribed there. Nothing here logs or keeps content.
 */
export interface BoxUpload {
  /** `members/<user id>` or `groups/<group id>`: the turn folder the file belongs to. */
  folder: string;
  /** `inboxName(...)` from @rift/core. */
  name: string;
  mimeType: string;
  data: Uint8Array;
}

export type BoxTranscript =
  | { status: "ok"; text: string; language: string | null; seconds: number }
  | { status: "too_long" | "empty"; seconds: number }
  | { status: "unavailable" | "busy" }
  | { status: "timeout" | "failed"; seconds?: number };

export class BoxMediaError extends Error {
  override name = "BoxMediaError";
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

/** Stores the file in the box; returns its path relative to the turn folder (`inbox/<name>`). */
export async function uploadToBox(
  endpoint: BoxEndpoint,
  file: BoxUpload,
  opts: { timeoutMs?: number; fetch?: typeof fetch } = {},
): Promise<{ path: string; bytes: number }> {
  const res = await (opts.fetch ?? fetch)(
    boxUrl(endpoint, "/media/upload", { folder: file.folder, name: file.name }),
    {
      method: "POST",
      headers: { ...boxHeaders(endpoint), "content-type": file.mimeType },
      body: file.data,
      signal: AbortSignal.timeout(opts.timeoutMs ?? 60_000),
    },
  );
  if (!res.ok) {
    await res.body?.cancel();
    throw new BoxMediaError(`box refused the upload (${res.status})`, res.status);
  }
  const body = (await res.json()) as { path?: unknown; bytes?: unknown };
  if (typeof body.path !== "string" || typeof body.bytes !== "number")
    throw new BoxMediaError("box answered the upload without a path");
  return { path: body.path, bytes: body.bytes };
}

const STATUSES = new Set(["ok", "too_long", "empty", "unavailable", "busy", "timeout", "failed"]);

/**
 * Transcribes a voice note already in the box. The box answers in NDJSON (a queue line,
 * keep-alives, one result); a broken stream or a missing result counts as `failed`.
 */
export async function transcribeInBox(
  endpoint: BoxEndpoint,
  file: { folder: string; name: string },
  opts: { timeoutMs?: number; fetch?: typeof fetch } = {},
): Promise<BoxTranscript> {
  let res: Response;
  try {
    res = await (opts.fetch ?? fetch)(boxUrl(endpoint, "/media/transcribe"), {
      method: "POST",
      headers: { ...boxHeaders(endpoint), "content-type": "application/json" },
      body: JSON.stringify(file),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 30 * 60_000),
    });
  } catch (error) {
    return { status: isTimeout(error) ? "timeout" : "failed" };
  }
  if (!res.ok || !res.body) {
    await res.body?.cancel();
    return { status: "failed" };
  }
  try {
    let result: BoxTranscript = { status: "failed" };
    for (const line of (await res.text()).split("\n")) {
      if (!line.trim()) continue;
      const event = JSON.parse(line) as { type?: unknown; status?: unknown };
      if (
        event.type === "result" &&
        typeof event.status === "string" &&
        STATUSES.has(event.status)
      ) {
        const { type: _type, ...rest } = event;
        result = rest as BoxTranscript;
      }
    }
    return result;
  } catch (error) {
    return { status: isTimeout(error) ? "timeout" : "failed" };
  }
}

const isTimeout = (error: unknown): boolean =>
  error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
