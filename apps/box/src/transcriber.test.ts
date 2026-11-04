import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cleanTranscript, Transcriber, whisperTimeoutMs } from "./transcriber.js";

/**
 * Fake ffmpeg and whisper-cli (small Node scripts, no binaries in the repo). A "note" is a text
 * file: `<seconds> <behaviour>`. The fake ffmpeg writes a WAV of that length starting with the
 * text; the fake whisper reads it back and answers, fails, hangs or hears nothing. A lock file
 * proves no two whisper processes ever run at once.
 */
const dir = mkdtempSync(join(tmpdir(), "box-whisper-"));
const script = (name: string, body: string) => {
  const path = join(dir, name);
  writeFileSync(path, `#!/usr/bin/env node\n${body}`);
  chmodSync(path, 0o755);
  return path;
};
const ffmpeg = script(
  "ffmpeg",
  `const fs = require("node:fs");
const a = process.argv.slice(2);
const input = fs.readFileSync(a[a.indexOf("-i") + 1], "utf8");
const cap = Number(a[a.indexOf("-t") + 1]);
const secs = Math.min(Number(input.split(" ")[0]), cap);
const wav = Buffer.alloc(44 + Math.round(secs * 32000));
wav.write(input, 44);
fs.writeFileSync(a.at(-1), wav);`,
);
const whisper = script(
  "whisper-cli",
  `const fs = require("node:fs");
const a = process.argv.slice(2);
const arg = (f) => a[a.indexOf(f) + 1];
if (arg("-l") !== "auto") process.exit(9);
const lock = ${JSON.stringify(join(dir, "running"))};
try { fs.writeFileSync(lock, "", { flag: "wx" }); } catch { process.exit(7); }
const note = fs.readFileSync(arg("-f")).subarray(44, 120).toString("utf8").replace(/\\0+$/, "");
const model = arg("-m").split("/").at(-1);
const done = (code) => { fs.rmSync(lock, { force: true }); process.exit(code); };
setTimeout(() => {
  if (note.includes("fail")) return done(1);
  if (note.includes("hang")) return setTimeout(() => done(0), 60000);
  const text = note.includes("blank") ? " [BLANK_AUDIO]" : " heard " + note.split(" ")[1] + " on " + model;
  fs.writeFileSync(arg("-of") + ".json", JSON.stringify({ result: { language: "ms" }, transcription: [{ text }] }));
  done(0);
}, 80);`,
);
const small = join(dir, "ggml-small.bin");
const base = join(dir, "ggml-base.bin");
writeFileSync(small, "model");
writeFileSync(base, "model");
const note = (content: string) => {
  const path = join(dir, `${Math.random().toString(36).slice(2)}.ogg`);
  writeFileSync(path, content);
  return path;
};
const make = (over: Partial<ConstructorParameters<typeof Transcriber>[0]> = {}) =>
  new Transcriber({ whisperBin: whisper, ffmpegBin: ffmpeg, model: small, ...over });

// Every test here starts the fake ffmpeg and whisper as Node processes, two or more per note:
// well over vitest's 5 s default on a busy CI runner, though each takes well under a second alone.
describe("Transcriber (ADR-0014: whisper.cpp in the box)", { timeout: 30_000 }, () => {
  it("transcribes with language auto-detection and reports the length", async () => {
    expect(await make().transcribe(note("42 swim"))).toEqual({
      status: "ok",
      text: "heard swim on ggml-small.bin",
      language: "ms",
      seconds: 42,
    });
  });

  it("runs one note at a time, in order", async () => {
    const t = make();
    const results = await Promise.all(
      ["a", "b", "c", "d"].map((w) => t.transcribe(note(`3 ${w}`))),
    );
    // A concurrent run would have exited 7 (lock held) and come back as failed.
    expect(results.map((r) => r.status)).toEqual(["ok", "ok", "ok", "ok"]);
    expect(results.map((r) => (r.status === "ok" ? r.text.split(" ")[1] : ""))).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
    expect(t.pending).toBe(0);
  });

  it("refuses notes over 10 minutes from the decoded length, not the sender's metadata", async () => {
    expect(await make().transcribe(note("900 long"))).toEqual({ status: "too_long", seconds: 601 });
    expect((await make().transcribe(note("600 ok"))).status).toBe("ok");
  });

  it("answers failed, timeout and empty instead of hanging or guessing", async () => {
    expect(await make().transcribe(note("5 fail"))).toEqual({ status: "failed", seconds: 5 });
    expect(await make().transcribe(note("5 blank"))).toEqual({ status: "empty", seconds: 5 });
    expect(await make({ timeoutMs: () => 300 }).transcribe(note("5 hang"))).toEqual({
      status: "timeout",
      seconds: 5,
    });
    rmSync(join(dir, "running"), { force: true }); // the killed fake can't clean up after itself
  });

  it("is unavailable without a model or binaries (local development)", async () => {
    expect(await make({ model: undefined }).transcribe(note("5 x"))).toEqual({
      status: "unavailable",
    });
    expect(await make({ model: join(dir, "nope.bin") }).transcribe(note("5 x"))).toEqual({
      status: "unavailable",
    });
    expect(
      await make({ whisperBin: join(dir, "missing-whisper") }).transcribe(note("5 x")),
    ).toEqual({ status: "unavailable" });
  });

  it("falls back to the base model when memory is tight", async () => {
    const tight = make({ fallbackModel: base, freeBytes: () => 512 * 1024 ** 2 });
    const r = await tight.transcribe(note("5 x"));
    expect(r.status === "ok" && r.text).toBe("heard x on ggml-base.bin");
  });

  it("drops a waiting note and stops a running one when the caller hangs up", async () => {
    const t = make({ timeoutMs: () => 30_000 });
    const running = new AbortController();
    const waiting = new AbortController();
    const first = t.transcribe(note("5 hang"), running.signal);
    const second = t.transcribe(note("5 b"), waiting.signal);
    waiting.abort();
    await new Promise((r) => setTimeout(r, 300));
    running.abort();
    expect(await first).toMatchObject({ status: "failed" });
    expect(await second).toEqual({ status: "failed" });
    rmSync(join(dir, "running"), { force: true });
    expect(t.pending).toBe(0);
  });

  it("caps the queue", async () => {
    const t = make({ maxQueue: 1 });
    const first = t.transcribe(note("2 a"));
    expect(await t.transcribe(note("2 b"))).toEqual({ status: "busy" });
    expect((await first).status).toBe("ok");
  });
});

describe("transcript clean-up", () => {
  it("drops Whisper's non-speech tags", () => {
    expect(cleanTranscript(" [BLANK_AUDIO] ")).toBe("");
    expect(cleanTranscript(" (music) Swim on [Music] Tuesday ")).toBe("Swim on Tuesday");
    expect(cleanTranscript("PTM [on the 23rd] at 6")).toBe("PTM [on the 23rd] at 6");
  });

  it("gives long notes more time", () => {
    expect(whisperTimeoutMs(600)).toBe(60_000 + 1_200_000);
  });
});
