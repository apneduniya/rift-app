import type { IncomingMessage, ServerResponse } from "node:http";
import type { MediaKind, MediaMeta } from "../shared/model.js";
import { newId, type SimState } from "./state.js";
import type { SimStore } from "./store.js";

const MAX_BYTES = 16 * 1024 * 1024;
const KINDS = new Set<MediaKind>(["image", "audio", "video", "document", "sticker"]);

function kindFor(mimeType: string, requested: string | null): MediaKind {
  if (requested && KINDS.has(requested as MediaKind)) return requested as MediaKind;
  if (mimeType === "image/webp") return "sticker";
  if (mimeType.startsWith("image/")) return "image";
  if (mimeType.startsWith("audio/")) return "audio";
  if (mimeType.startsWith("video/")) return "video";
  return "document";
}

async function readBody(req: IncomingMessage): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > MAX_BYTES) return null;
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

/** POST /api/media?kind=&name=&voice=1 with the raw file as the body → `{ media: MediaMeta }`. */
export async function handleMediaUpload(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  state: SimState,
  store: SimStore,
): Promise<void> {
  const body = await readBody(req);
  if (!body || body.length === 0) {
    res.writeHead(body ? 400 : 413, { "content-type": "text/plain" });
    res.end(body ? "empty upload" : "too large (16 MB max)");
    return;
  }
  const mimeType = (req.headers["content-type"] ?? "application/octet-stream").split(";")[0] ?? "";
  const meta: MediaMeta = {
    id: newId("m-"),
    kind: kindFor(mimeType, url.searchParams.get("kind")),
    mimeType: mimeType || "application/octet-stream",
    size: body.length,
  };
  const name = url.searchParams.get("name");
  if (name) meta.fileName = name.slice(0, 200);
  if (url.searchParams.get("voice") === "1" && meta.kind === "audio") meta.voice = true;
  await store.putMedia(meta.id, body);
  state.registerMedia(meta);
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ media: meta }));
}

/** GET /media/<id> for the UI. Local dev only, so no per-person access check. */
export async function handleMediaGet(
  res: ServerResponse,
  id: string,
  state: SimState,
  store: SimStore,
): Promise<void> {
  const meta = state.mediaMeta(id);
  const data = meta ? await store.getMedia(id) : null;
  if (!meta || !data) {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
    return;
  }
  const headers: Record<string, string> = {
    "content-type": meta.mimeType,
    "content-length": String(data.length),
    "cache-control": "private, max-age=31536000, immutable",
    "x-content-type-options": "nosniff",
  };
  if (meta.kind === "document") {
    headers["content-disposition"] =
      `attachment; filename="${(meta.fileName ?? id).replace(/[^\w.-]/g, "_")}"`;
  }
  res.writeHead(200, headers);
  res.end(data);
}
