import { spawn } from "node:child_process";
import { access, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { freemem, tmpdir } from "node:os";
import { join } from "node:path";
import { MEDIA_LIMITS } from "@rift/core";
import { z } from "zod";

/**
 * Voice notes to text inside the household box (ADR-0014 decision record, 2026-10-17): ffmpeg turns
 * the note into 16 kHz mono WAV, then whisper.cpp's `whisper-cli` transcribes it with the
 * multilingual model and auto-detected language. One note at a time: a single queue, one
 * `whisper-cli` process per note, so RAM stays at one model (about 0.85 GB for `small`) however
 * many notes arrive, and is given back between notes. Audio never leaves the box.
 */
export type TranscribeResult =
  | { status: "ok"; text: string; language: string | null; seconds: number }
  | { status: "too_long"; seconds: number }
  /** whisper-cli, ffmpeg or the model is missing (local development without scripts/dev/whisper.sh). */
  | { status: "unavailable" }
  | { status: "busy" }
  /** Nothing intelligible (silence, noise). */
  | { status: "empty"; seconds: number }
  | { status: "timeout" | "failed"; seconds?: number };

export interface TranscriberOptions {
  whisperBin: string;
  ffmpegBin: string;
  /** The `small` multilingual model (ggml). Unset or missing file → `unavailable`. */
  model: string | undefined;
  /** The `base` model, used instead when free memory is below `minFreeBytes`. */
  fallbackModel?: string | undefined;
  /** Below this much free memory the fallback model is used (default 1.5 GB). */
  minFreeBytes?: number;
  threads?: number;
  maxSeconds?: number;
  /** Notes waiting beyond this are refused with `busy` (default 20). */
  maxQueue?: number;
  /** Test seams. */
  freeBytes?: () => number;
  timeoutMs?: (seconds: number) => number;
}

/** 16 kHz, mono, 16-bit PCM: bytes per second of WAV. */
const WAV_BYTES_PER_SECOND = 16_000 * 2;
const STDERR_LIMIT = 8 * 1024;

/** The model's wall-clock budget: a minute plus twice the note (M2 CPU: ≈ 0.4× real time). */
export const whisperTimeoutMs = (seconds: number): number => 60_000 + Math.ceil(seconds) * 2_000;

const WhisperJson = z.object({
  result: z.object({ language: z.string().optional() }).optional(),
  transcription: z.array(z.object({ text: z.string() })),
});

export class Transcriber {
  private chain: Promise<unknown> = Promise.resolve();
  private waiting = 0;
  private readonly opts: Required<
    Pick<TranscriberOptions, "minFreeBytes" | "threads" | "maxSeconds" | "maxQueue">
  > &
    TranscriberOptions;

  constructor(opts: TranscriberOptions) {
    this.opts = {
      minFreeBytes: 1.5 * 1024 ** 3,
      threads: 4,
      maxSeconds: MEDIA_LIMITS.audio.maxSeconds,
      maxQueue: 20,
      ...opts,
    };
  }

  /** Notes queued or running right now. */
  get pending(): number {
    return this.waiting;
  }

  /**
   * Transcribes `file` after every note queued before it; never two at once. `signal` (the caller
   * hung up) drops a note still waiting and kills one running.
   */
  transcribe(file: string, signal?: AbortSignal): Promise<TranscribeResult> {
    if (this.waiting >= this.opts.maxQueue) return Promise.resolve({ status: "busy" });
    this.waiting++;
    const job = this.chain.then((): Promise<TranscribeResult> =>
      signal?.aborted ? Promise.resolve({ status: "failed" }) : this.run(file, signal),
    );
    this.chain = job.catch(() => undefined);
    return job
      .catch((): TranscribeResult => ({ status: "failed" }))
      .finally(() => {
        this.waiting--;
      });
  }

  private async model(): Promise<string | null> {
    const { model, fallbackModel, minFreeBytes } = this.opts;
    const free = (this.opts.freeBytes ?? freemem)();
    const pick = fallbackModel && free < minFreeBytes ? fallbackModel : model;
    if (!pick) return null;
    return (await exists(pick)) ? pick : null;
  }

  private async run(file: string, signal?: AbortSignal): Promise<TranscribeResult> {
    const model = await this.model();
    if (!model) return { status: "unavailable" };
    const dir = await mkdtemp(join(tmpdir(), "otie-voice-"));
    try {
      const wav = join(dir, "note.wav");
      // Cut just past the limit, so a long note costs seconds to convert and is still detected.
      const cap = String(this.opts.maxSeconds + 1);
      const conv = await run(
        this.opts.ffmpegBin,
        ["-nostdin", "-hide_banner", "-loglevel", "error", "-i", file, "-t", cap].concat([
          "-vn",
          "-ar",
          "16000",
          "-ac",
          "1",
          "-c:a",
          "pcm_s16le",
          "-f",
          "wav",
          wav,
        ]),
        60_000,
        signal,
      );
      if (conv.code === "missing") return { status: "unavailable" };
      if (conv.code !== 0) return { status: "failed" };
      const seconds = Math.max(0, ((await stat(wav)).size - 44) / WAV_BYTES_PER_SECOND);
      if (seconds > this.opts.maxSeconds) return { status: "too_long", seconds };

      const out = join(dir, "note");
      const timeout = (this.opts.timeoutMs ?? whisperTimeoutMs)(seconds);
      const args = ["-m", model, "-f", wav, "-l", "auto", "-t", String(this.opts.threads)];
      const w = await run(
        this.opts.whisperBin,
        [...args, "-np", "-nt", "-oj", "-of", out],
        timeout,
        signal,
      );
      if (w.code === "missing") return { status: "unavailable" };
      if (w.code === "timeout") return { status: "timeout", seconds };
      if (w.code !== 0) return { status: "failed", seconds };
      const parsed = WhisperJson.safeParse(JSON.parse(await readFile(`${out}.json`, "utf8")));
      if (!parsed.success) return { status: "failed", seconds };
      const text = cleanTranscript(parsed.data.transcription.map((s) => s.text).join(""));
      if (!text) return { status: "empty", seconds };
      return { status: "ok", text, language: parsed.data.result?.language ?? null, seconds };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

/**
 * Whisper's non-speech tags (`[BLANK_AUDIO]`, `(music)`, `[Music]`) and runs of spaces removed.
 * Bracketed text in the middle of speech is kept only if it holds more than one word.
 */
export function cleanTranscript(raw: string): string {
  return raw
    .replace(/\[[A-Z_ ]+\]|\[[^\]\s]*\]|\([^)\s]*\)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

type RunCode = number | "missing" | "timeout";

/** Runs a binary with no shell, a time limit (SIGKILL) and bounded stderr, which is never logged. */
function run(
  bin: string,
  args: string[],
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ code: RunCode }> {
  return new Promise((resolve) => {
    const child = spawn(bin, args, {
      stdio: ["ignore", "ignore", "pipe"],
      ...(signal ? { signal, killSignal: "SIGKILL" as const } : {}),
    });
    let stderr = 0;
    let done = false;
    const finish = (code: RunCode) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code });
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish("timeout");
    }, timeoutMs);
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.length;
      if (stderr > STDERR_LIMIT) child.stderr.removeAllListeners("data").resume();
    });
    child.on("error", (error: NodeJS.ErrnoException) =>
      finish(error.code === "ENOENT" || error.code === "EACCES" ? "missing" : 1),
    ); // an abort arrives here as AbortError: a plain failure
    child.on("close", (code) => finish(code ?? 1));
  });
}
