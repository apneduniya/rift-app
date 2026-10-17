import { type BoxEndpoint, transcribeInBox, uploadToBox } from "@rift/box-manager";
import type { MediaRef } from "@rift/channels";
import { checkMedia, inboxName, MEDIA_LIMITS, type StoredMedia } from "@rift/core";
import { MEDIA_REPLIES } from "./media-replies.js";

/**
 * Attachments of known users' messages to Otie (ADR-0014 as built). The gateway is the only
 * component holding the channel's media handles (Baileys keeps them in memory, and WhatsApp's
 * links expire in minutes), so it downloads, checks the limits, hands the file to the household
 * box over the box agent API and, for a voice note, has the box transcribe it. Bytes are never
 * stored in Postgres or logged; the message keeps only the state and the box path.
 */

/**
 * What to store for an inbound message's attachments before anything is downloaded. Messages to
 * Otie get `pending` (Otie will open it) or `rejected` (over a limit, by the sender's own
 * metadata); everything else (group chatter, video, stickers) keeps a plain marker.
 */
export function planMedia(media: readonly MediaRef[], addressed: boolean): StoredMedia[] {
  return media.map(({ handle: _handle, ...ref }) => {
    const stored: StoredMedia = { ...ref };
    if (!addressed) return stored;
    const verdict = checkMedia(ref);
    if (verdict.ok) return { ...stored, state: "pending" };
    if (verdict.reason === "unsupported") return stored;
    return { ...stored, state: "rejected", reason: verdict.reason };
  });
}

/** True when the gateway has work to do (or a fixed reply to send) for these attachments. */
export const needsHandoff = (media: readonly StoredMedia[]): boolean =>
  media.some((m) => m.state === "pending" || m.state === "rejected");

/** `pending` attachments the gateway won't open after all (no turn coming) lose their state. */
export const withoutPending = (media: readonly StoredMedia[]): StoredMedia[] =>
  media.map((m) => {
    if (m.state !== "pending") return m;
    const { state: _state, ...rest } = m;
    return rest;
  });

export interface MediaJob {
  /** Rift's message id: the inbox file name. */
  messageId: string;
  /** The turn folder: `members/<user id>` or `groups/<group id>`. */
  folder: string;
  text: string;
  media: StoredMedia[];
  /** The channel handles, in the same order as `media`. */
  handles: readonly string[];
}

export interface MediaDeps {
  download: (handle: string) => Promise<Buffer>;
  /** The household box the person's turns run in, started if needed; null without a plan. */
  box: () => Promise<BoxEndpoint | null>;
  /** Local development: say how to set up transcription instead of "couldn't make it out". */
  devHints?: boolean;
  downloadTimeoutMs?: number;
  fetch?: typeof fetch;
}

export interface MediaOutcome {
  media: StoredMedia[];
  /** The voice note's transcript, which becomes the message text. */
  text?: string;
  /** A fixed reply when the message has nothing else for a turn to answer. */
  reply?: string;
  /** True with `reply`: no turn is needed for this message. */
  answered: boolean;
}

export async function handOff(job: MediaJob, deps: MediaDeps): Promise<MediaOutcome> {
  const media = job.media.map((m) => ({ ...m }));
  let endpoint: BoxEndpoint | null | undefined;
  let transcript: string | undefined;
  for (const [i, item] of media.entries()) {
    if (item.state !== "pending") continue;
    const verdict = checkMedia(item);
    const handle = job.handles[i];
    if (!verdict.ok || !handle) {
      Object.assign(item, { state: "failed", reason: "failed" });
      continue;
    }
    let data: Buffer;
    try {
      data = await withTimeout(deps.download(handle), deps.downloadTimeoutMs ?? 60_000);
    } catch {
      Object.assign(item, { state: "failed", reason: "download" });
      continue;
    }
    item.bytes = data.length;
    if (data.length > MEDIA_LIMITS[verdict.class].maxBytes) {
      Object.assign(item, { state: "rejected", reason: "too_big" });
      continue;
    }
    try {
      endpoint ??= await deps.box();
      if (!endpoint) throw new Error("no box");
      const name = inboxName(job.messageId, verdict.ext, i);
      const fetchOpt = deps.fetch ? { fetch: deps.fetch } : {};
      const saved = await uploadToBox(
        endpoint,
        { folder: job.folder, name, mimeType: item.mimeType, data },
        fetchOpt,
      );
      Object.assign(item, { state: "saved", path: saved.path });
      if (verdict.class !== "audio") continue;
      const t = await transcribeInBox(endpoint, { folder: job.folder, name }, fetchOpt);
      if ("seconds" in t && t.seconds !== undefined) item.seconds = Math.round(t.seconds);
      if (t.status === "ok") {
        transcript = t.text;
        if (t.language) item.language = t.language;
      } else if (t.status === "too_long")
        Object.assign(item, { state: "rejected", reason: "too_long" });
      else if (t.status === "unavailable")
        Object.assign(item, { state: "failed", reason: "unavailable" });
      else
        Object.assign(item, {
          state: "failed",
          reason: t.status === "timeout" ? "timeout" : "failed",
        });
    } catch {
      Object.assign(item, { state: "failed", reason: "box" });
    }
  }

  const hasContent =
    (transcript ?? job.text).trim() !== "" || media.some((m) => m.state === "saved");
  const reply = hasContent ? undefined : replyFor(media, deps.devHints === true);
  return {
    media,
    ...(transcript === undefined ? {} : { text: transcript }),
    ...(reply ? { reply } : {}),
    answered: reply !== undefined,
  };
}

function replyFor(media: readonly StoredMedia[], devHints: boolean): string | undefined {
  for (const m of media) {
    if (m.state === "rejected")
      return m.reason === "too_long" ? MEDIA_REPLIES.tooLong : MEDIA_REPLIES.tooBig;
    if (m.state !== "failed") continue;
    if (m.kind !== "audio") return MEDIA_REPLIES.failed;
    return m.reason === "unavailable" && devHints
      ? MEDIA_REPLIES.devNoWhisper
      : MEDIA_REPLIES.unclear;
  }
  return undefined;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("timed out")), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}
