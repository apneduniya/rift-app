/**
 * Media limits and the stored shape of an attachment (ADR-0014 as built). Shared by the gateway
 * (checks before downloading), the box agent (checks the real file again) and the worker (prompt
 * lines). Media itself never enters Postgres: a message's `media` JSON holds only these fields.
 */

/** What Otie opens. Video and stickers are only shown as markers. */
export type MediaClass = "audio" | "image" | "pdf" | "text" | "office";

export const MEDIA_LIMITS = {
  /** Voice notes and audio files: 10 minutes and 16 MB (WhatsApp's own audio cap is 16 MB). */
  audio: { maxBytes: 16 * 1024 * 1024, maxSeconds: 10 * 60 },
  image: { maxBytes: 10 * 1024 * 1024 },
  pdf: { maxBytes: 20 * 1024 * 1024, maxPages: 50 },
  /** Plain-text documents (.txt, .md, .csv; OT-108): 1 MB is a long document. */
  text: { maxBytes: 1024 * 1024 },
  /** Word and Excel files (.docx, .xlsx), turned into text inside the box (ADR-0037 §8). */
  office: { maxBytes: 10 * 1024 * 1024 },
} as const;

/** Upload cap for any one file (the largest class). */
export const MEDIA_MAX_BYTES = MEDIA_LIMITS.pdf.maxBytes;

/** Accepted types → file extension. The extension is the only part of a stored name not ours. */
const EXTENSIONS: Readonly<Record<string, readonly [MediaClass, string]>> = {
  "audio/ogg": ["audio", "ogg"],
  "audio/opus": ["audio", "opus"],
  "audio/mpeg": ["audio", "mp3"],
  "audio/mp4": ["audio", "m4a"],
  "audio/x-m4a": ["audio", "m4a"],
  "audio/aac": ["audio", "aac"],
  "audio/amr": ["audio", "amr"],
  "audio/webm": ["audio", "webm"],
  "audio/wav": ["audio", "wav"],
  "audio/x-wav": ["audio", "wav"],
  "image/jpeg": ["image", "jpg"],
  "image/png": ["image", "png"],
  "image/webp": ["image", "webp"],
  "image/gif": ["image", "gif"],
  "application/pdf": ["pdf", "pdf"],
  "text/plain": ["text", "txt"],
  "text/markdown": ["text", "md"],
  "text/x-markdown": ["text", "md"],
  "text/csv": ["text", "csv"],
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ["office", "docx"],
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ["office", "xlsx"],
};

/**
 * Phones often send a text document as a generic type. Only then, a `.md`, `.markdown`, `.txt` or
 * `.csv` name makes it text (OT-108). The stored name still takes Rift's own extension, and the box
 * checks the bytes are UTF-8 text before anything opens it.
 */
const GENERIC = new Set(["application/octet-stream", "binary/octet-stream", ""]);
const BY_NAME: ReadonlyArray<readonly [RegExp, MediaClass, string]> = [
  [/\.(md|markdown)$/i, "text", "md"],
  [/\.txt$/i, "text", "txt"],
  [/\.csv$/i, "text", "csv"],
  [/\.docx$/i, "office", "docx"],
  [/\.xlsx$/i, "office", "xlsx"],
];

function typeOf(m: MediaFacts): readonly [MediaClass, string] | undefined {
  const mime = baseMime(m.mimeType);
  // Own keys only: a sender-chosen type like "constructor" or "__proto__" must not find an
  // inherited property (review bot on #113).
  const known = Object.hasOwn(EXTENSIONS, mime) ? EXTENSIONS[mime] : undefined;
  if (known) return known;
  if (m.kind !== "document" || !GENERIC.has(mime) || !m.fileName) return undefined;
  const name = BY_NAME.find(([re]) => re.test(m.fileName ?? ""));
  return name ? [name[1], name[2]] : undefined;
}

/** Extension → class, for the box agent's checks on names it is given. */
export const MEDIA_EXTENSIONS: ReadonlyMap<string, MediaClass> = new Map(
  Object.values(EXTENSIONS).map(([cls, ext]) => [ext, cls]),
);

/** `audio/ogg; codecs=opus` → `audio/ogg`. */
export const baseMime = (mimeType: string): string =>
  (mimeType.split(";")[0] ?? "").trim().toLowerCase();

export type MediaRejection = "too_long" | "too_big" | "too_many_pages" | "unsupported";

export type MediaVerdict =
  { ok: true; class: MediaClass; ext: string } | { ok: false; reason: MediaRejection };

/** The attachment as the channel described it (`MediaRef` in @rift/channels). */
export interface MediaFacts {
  kind: string;
  mimeType: string;
  bytes?: number | undefined;
  seconds?: number | undefined;
  pages?: number | undefined;
  /** The sender's file name: only its ending is ever read, to spot a text or Office document (OT-108). */
  fileName?: string | undefined;
}

/**
 * Whether Otie opens this attachment, from what the sender's app reported. Video and stickers
 * are `unsupported` (kept as markers). Unknown sizes pass here and are checked on the real file.
 */
export function checkMedia(m: MediaFacts): MediaVerdict {
  if (m.kind === "video" || m.kind === "sticker") return { ok: false, reason: "unsupported" };
  const entry = typeOf(m);
  if (!entry) return { ok: false, reason: "unsupported" };
  const [cls, ext] = entry;
  const limits = MEDIA_LIMITS[cls];
  if (m.bytes !== undefined && m.bytes > limits.maxBytes) return { ok: false, reason: "too_big" };
  if (cls === "audio" && m.seconds !== undefined && m.seconds > MEDIA_LIMITS.audio.maxSeconds)
    return { ok: false, reason: "too_long" };
  if (cls === "pdf" && m.pages !== undefined && m.pages > MEDIA_LIMITS.pdf.maxPages)
    return { ok: false, reason: "too_many_pages" };
  return { ok: true, class: cls, ext };
}

/**
 * The stored name of a message's attachment in the turn folder's inbox: Rift's own message id
 * (a UUID) and the extension for its type, so no sender-supplied text ever reaches a path.
 */
export function inboxName(messageId: string, ext: string, index = 0): string {
  return index === 0 ? `${messageId}.${ext}` : `${messageId}-${index}.${ext}`;
}

/** Names the box agent accepts: `<uuid>[-n].<known extension>`. */
export const INBOX_NAME =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(-[1-9])?\.([a-z0-9]{2,4})$/;

/** Where the attachment is in its life; absent on messages stored before ADR-0014 as built. */
export type MediaState =
  /** The gateway is downloading it or handing it to the box (or transcribing a voice note). */
  | "pending"
  /** In the turn folder at `path`. Audio: transcribed into the message text. */
  | "saved"
  /** Not opened: over a limit or a type Otie doesn't read. The person was told for audio. */
  | "rejected"
  /** Download, hand-off or transcription failed. */
  | "failed";

/** One element of `messages.media`: the channel's `MediaRef` plus what Otie did with it. */
export interface StoredMedia {
  kind: string;
  mimeType: string;
  voice?: boolean;
  caption?: string;
  bytes?: number;
  seconds?: number;
  pages?: number;
  fileName?: string;
  state?: MediaState;
  /** `unreadable`: a Word or Excel file the box couldn't convert (often password-protected). */
  reason?:
    MediaRejection | "download" | "box" | "timeout" | "failed" | "unavailable" | "unreadable";
  /** Relative to the turn folder (`inbox/<name>`); the box's own path, never a host path. */
  path?: string;
  /** Spoken language Whisper detected (ISO 639-1), voice notes only. */
  language?: string;
}

/** `0:42`, `10:00`: the length shown with a voice note. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
