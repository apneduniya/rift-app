import { randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { chmod, mkdir, open, readFile, realpath, rename, rm } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { join, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { INBOX_NAME, MEDIA_EXTENSIONS, MEDIA_LIMITS, type MediaClass } from "@rift/core";

/**
 * Attachments handed to the box by the gateway (ADR-0014 as built). Each lands in the turn
 * folder's inbox, `<root>/members/<user id>/inbox/<message id>.<ext>` (or `groups/<group id>/…`),
 * where that member's or group's turns can open it with their file tools and nobody else's can
 * (ADR-0016 §1a). Names are Rift's own message ids plus an extension from a fixed list, checked
 * again here, so nothing the sender chose ever becomes part of a path.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SCOPES = new Set(["members", "groups"]);

export class MediaError extends Error {
  override name = "MediaError";
  constructor(
    readonly status: 400 | 413 | 415,
    message: string,
  ) {
    super(message);
  }
}

export interface InboxFile {
  /** Absolute path in the box. */
  absolute: string;
  /** Relative to the turn folder: what the prompt shows (`inbox/<name>`). */
  path: string;
  class: MediaClass;
}

/** `members/<uuid>` or `groups/<uuid>` and a valid inbox name → where the file lives. */
export function inboxFile(root: string, folder: unknown, name: unknown): InboxFile {
  if (typeof folder !== "string" || typeof name !== "string")
    throw new MediaError(400, "folder and name are required");
  const [scope, id, ...rest] = folder.split("/");
  if (!scope || !SCOPES.has(scope) || !id || !UUID.test(id) || rest.length > 0)
    throw new MediaError(400, "folder must be members/<id> or groups/<id>");
  const match = INBOX_NAME.exec(name);
  const cls = match?.[2] ? MEDIA_EXTENSIONS.get(match[2]) : undefined;
  if (!cls) throw new MediaError(400, "name must be <message id>.<known extension>");
  return { absolute: join(root, scope, id, "inbox", name), path: `inbox/${name}`, class: cls };
}

/**
 * Plain text (OT-108), checked over the whole file: no NUL bytes, and valid UTF-8 to the last byte
 * (a sequence cut off at the end fails). Anything binary sent as .txt or .md is refused.
 */
function isText(data: Buffer): boolean {
  if (data.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(data);
    return true;
  } catch {
    return false;
  }
}

/** The first `n` bytes of a file, only as many as it has. */
async function headOf(path: string, n: number): Promise<Buffer> {
  const handle = await open(path, "r");
  try {
    const head = Buffer.alloc(n);
    const { bytesRead } = await handle.read(head, 0, n, 0);
    return head.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** File signatures for what the model opens; audio is decoded by ffmpeg, which checks it. */
function looksLike(cls: MediaClass, ext: string, head: Buffer): boolean {
  if (cls === "audio") return true;
  if (cls === "pdf") return head.subarray(0, 5).toString("latin1") === "%PDF-";
  const ascii = head.toString("latin1");
  switch (ext) {
    case "jpg":
      return head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
    case "png":
      return ascii.startsWith("\x89PNG\r\n\x1a\n");
    case "gif":
      return ascii.startsWith("GIF8");
    case "webp":
      return ascii.startsWith("RIFF") && ascii.slice(8, 12) === "WEBP";
    default:
      return false;
  }
}

/**
 * Streams the request body into the inbox: size-capped per type, written to a temporary file
 * (0600) and renamed into place, so a turn never sees half a file. Returns the stored size.
 *
 * With separate users per member (ADR-0026) the turn's CLI is another user in the folder's group,
 * so the inbox is 0750 and its files 0640; the folder's setgid bit gives them its group.
 */
export async function saveUpload(
  req: IncomingMessage,
  root: string,
  file: InboxFile,
  modes: { dir: number; file: number } = { dir: 0o700, file: 0o600 },
): Promise<number> {
  const max = MEDIA_LIMITS[file.class].maxBytes;
  const declared = Number(req.headers["content-length"] ?? Number.NaN);
  if (Number.isFinite(declared) && declared > max) throw new MediaError(413, "file too large");
  const dir = join(file.absolute, "..");
  await mkdir(dir, { recursive: true, mode: modes.dir });
  // The inbox must really be inside the workspace (no symlinked folders).
  const [realRoot, realDir] = await Promise.all([realpath(root), realpath(dir)]);
  if (!realDir.startsWith(realRoot + sep)) throw new MediaError(400, "inbox outside workspace");

  const tmp = join(dir, `.upload-${randomBytes(8).toString("hex")}`);
  let size = 0;
  try {
    const out = createWriteStream(tmp, { flags: "wx", mode: 0o600 });
    await pipeline(
      req,
      async function* (source: AsyncIterable<Buffer>) {
        for await (const chunk of source) {
          size += chunk.length;
          if (size > max) throw new MediaError(413, "file too large");
          yield chunk;
        }
      },
      out,
    );
    if (size === 0) throw new MediaError(400, "empty file");
    const ext = file.path.slice(file.path.lastIndexOf(".") + 1);
    // A text file is checked whole (it is capped at 1 MB): every byte UTF-8, none NUL (review bot
    // on #113). Other types by their signature, from the bytes actually read.
    const ok =
      file.class === "text"
        ? isText(await readFile(tmp))
        : looksLike(file.class, ext, await headOf(tmp, 16));
    if (!ok) throw new MediaError(415, "content does not match type");
    if (modes.file !== 0o600) await chmod(tmp, modes.file);
    await rename(tmp, file.absolute);
    return size;
  } catch (error) {
    await rm(tmp, { force: true });
    throw error;
  }
}
