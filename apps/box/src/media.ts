import { randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { chmod, mkdir, open, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { join, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { INBOX_NAME, MEDIA_EXTENSIONS, MEDIA_LIMITS, type MediaClass } from "@rift/core";
import { docxToText, OfficeError, xlsxToText } from "./office.js";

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
 * Whether decoded text holds a control character no text file has: anything below a space except
 * tab, line feed, carriage return and form feed; DEL; the C1 range.
 */
function hasControl(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (
      (c < 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0c && c !== 0x0d) ||
      (c >= 0x7f && c <= 0x9f)
    )
      return true;
  }
  return false;
}

/** `bytes` decoded strictly, or null when they aren't valid in `encoding`. */
function decodeStrict(encoding: string, bytes: Buffer): string | null {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/**
 * Plain text (OT-108) as UTF-8, checked over the whole file. Files in other encodings are text too:
 * Notepad's UTF-16 (with its byte-order mark) and Excel's Windows "CSV" (Windows-1252) would
 * otherwise be refused, and a resend fails the same way (review bot on #113). Those are decoded and
 * stored as UTF-8, so the agent's file tool reads them like any other. `null` when the file isn't
 * text: a NUL, UTF-16 that doesn't decode, or a decoded UTF-16 or Windows-1252 file with control
 * characters (binary data read as text).
 */
export function textAsUtf8(data: Buffer): Buffer | null {
  let text: string | null;
  if (data[0] === 0xff && data[1] === 0xfe) text = decodeStrict("utf-16le", data);
  else if (data[0] === 0xfe && data[1] === 0xff) text = decodeStrict("utf-16be", data);
  else if (data.includes(0)) return null;
  else {
    text = decodeStrict("utf-8", data);
    // Valid UTF-8 with no NUL is stored as sent, as before. Only a failed decode is read as
    // Windows-1252, which maps every byte but five to a character, so it must also have no controls.
    if (text !== null) return data;
    text = decodeStrict("windows-1252", data);
  }
  if (text === null || hasControl(text)) return null;
  return Buffer.from(text, "utf8");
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
  // .docx and .xlsx are zip files; their parts are checked when they're turned into text.
  if (cls === "office") return head.subarray(0, 4).toString("latin1") === "PK\x03\x04";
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
    // A text file is checked whole (it is capped at 1 MB) and stored as UTF-8 (review bot on #113).
    // Other types by their signature, from the bytes actually read.
    if (file.class === "text") {
      const data = await readFile(tmp);
      const text = textAsUtf8(data);
      if (!text) throw new MediaError(415, "content does not match type");
      if (text !== data) await writeFile(tmp, text);
    } else if (!looksLike(file.class, ext, await headOf(tmp, 16)))
      throw new MediaError(415, "content does not match type");
    if (modes.file !== 0o600) await chmod(tmp, modes.file);
    await rename(tmp, file.absolute);
    return size;
  } catch (error) {
    await rm(tmp, { force: true });
    throw error;
  }
}

/**
 * ADR-0037 §8: a Word or Excel upload becomes text the agent's file tool can read, written next to
 * it (`inbox/<id>.docx` → `inbox/<id>.docx.md`), with the inbox file's mode. Returns that text
 * file's path, which is what Otie is shown. A file that isn't a real document, or is too big once
 * unpacked, is removed and refused (415), so nothing half-read is left.
 */
export async function convertOffice(
  file: InboxFile,
  modes: { dir: number; file: number } = { dir: 0o700, file: 0o600 },
): Promise<string> {
  const ext = file.path.slice(file.path.lastIndexOf(".") + 1);
  try {
    const data = await readFile(file.absolute);
    const text = ext === "xlsx" ? await xlsxToText(data) : await docxToText(data);
    // Through a temporary file, as `saveUpload` does: a second upload of the same message
    // replaces the text, and a turn never sees half of it (review bot on #116).
    const tmp = `${file.absolute}.md.upload-${randomBytes(8).toString("hex")}`;
    try {
      await writeFile(tmp, `${text}\n`, { mode: 0o600, flag: "wx" });
      if (modes.file !== 0o600) await chmod(tmp, modes.file);
      await rename(tmp, `${file.absolute}.md`);
    } finally {
      await rm(tmp, { force: true });
    }
    return `${file.path}.md`;
  } catch (error) {
    await rm(file.absolute, { force: true });
    await rm(`${file.absolute}.md`, { force: true });
    if (error instanceof OfficeError) throw new MediaError(415, error.message);
    throw error;
  }
}
