// Shared by the demo recordings (signup-video.mjs, tour-video.mjs): the portal on the left, the
// WhatsApp simulator in phone view on the right, joined into one MP4.
import { execFileSync } from "node:child_process";
import { mkdirSync, renameSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

export const { chromium } = createRequire(new URL("../../apps/web/package.json", import.meta.url))(
  "@playwright/test",
);

export const env = (name, fallback) => {
  const v = process.env[name] ?? fallback;
  if (v === undefined) throw new Error(`${name} is not set`);
  return v;
};
export const log = (line) =>
  process.stdout.write(`${new Date().toISOString().slice(11, 19)} ${line}\n`);
export const beat = (ms = 900) => new Promise((r) => setTimeout(r, ms));

/**
 * Types `text` into a field as a person would. Keystrokes are sometimes lost partway (the page
 * drops them while it is busy), so the field is checked afterwards and filled if it fell short.
 */
export async function typeInto(field, text, delay = 60) {
  await field.click();
  await field.pressSequentially(text, { delay });
  const got = (await field.inputValue()).replace(/\s/g, "");
  if (got !== text.replace(/\s/g, "")) {
    log(`typing fell short (${got.length} of ${text.length} characters); filling the field`);
    await field.fill(text);
  }
}

/** The 6-digit code from the newest Otie email after `since`, printed by `cmd` (never logged). */
export async function emailCode(cmd, since) {
  for (let i = 0; i < 40; i++) {
    let code = "";
    try {
      code = execFileSync("sh", ["-c", cmd], {
        env: { ...process.env, SINCE: String(since) },
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    } catch {
      // Not there yet.
    }
    if (/^\d{6}$/.test(code)) return code;
    await beat(3000);
  }
  throw new Error("no sign-in code arrived within 2 minutes");
}

/** A simulator link (the portal's wa.me-style one, or a path) opened in phone view. */
export function phoneUrl(sim, url) {
  const u = new URL(url, sim);
  u.searchParams.set("view", "phone");
  return `${sim}${u.pathname}${u.search}`;
}

/** Fresh folders for the two recordings. */
export function prepare(out) {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(path.join(out, "portal"), { recursive: true });
  mkdirSync(path.join(out, "phone"), { recursive: true });
}

/** A browser context that records itself into `out/<name>`. */
export function recording(browser, out, name, size) {
  return browser.newContext({
    viewport: size,
    recordVideo: { dir: path.join(out, name), size },
  });
}

/**
 * The two pages' videos side by side, after their contexts are closed. Each page has its own
 * video (closed tabs too), so they are taken by page. The phone's starts `phoneAt` ms after the
 * portal's; the gap is a plain stage.
 */
export async function join(out, portal, phone, phoneAt, file) {
  renameSync(await portal.video().path(), path.join(out, "portal.webm"));
  renameSync(await phone.video().path(), path.join(out, "phone.webm"));
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-loglevel",
      "error",
      "-i",
      path.join(out, "portal.webm"),
      "-i",
      path.join(out, "phone.webm"),
      "-filter_complex",
      `[1:v]tpad=start_duration=${(phoneAt / 1000).toFixed(2)}:color=0xe6e9e7[p];[0:v][p]hstack=inputs=2[v]`,
      "-map",
      "[v]",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-crf",
      "20",
      "-movflags",
      "+faststart",
      path.join(out, file),
    ],
    { stdio: "inherit" },
  );
  return path.join(out, file);
}
