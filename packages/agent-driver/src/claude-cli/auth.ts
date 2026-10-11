/*
 * Derived from rocky-proxy `claude-cli/src/auth.ts` (Apache-2.0).
 * Copyright 2026 General Action, Inc. and rocky-proxy contributors.
 * Modified for Rift: headless sign-in. rocky-proxy spawned `claude auth login` with stdio ignored
 * and polled status, so it could neither return the sign-in URL nor accept the pasted code. Here
 * the login runs with piped stdio, the URL is parsed from its output, and the code the user copied
 * from Anthropic's page is written to its stdin. API-key paths, profiles and the account email are
 * gone; `claude setup-token` is never used; credential files are never read.
 * Licensed under the Apache License, Version 2.0; see LICENSE in this package.
 */
import type { ChildProcess } from "node:child_process";
import { AuthFlowError } from "../core/errors.js";
import { type ProcessRuntime, settledWithin, spawnCli, terminate } from "../core/process.js";
import { TextRingBuffer } from "../core/ring-buffer.js";
import type { AuthStatusResult } from "../core/types.js";

/** The only login invocation this package makes. Subscription sign-in via Anthropic's own page. */
export const CLAUDE_LOGIN_ARGS: readonly string[] = ["auth", "login", "--claudeai"];
export const CLAUDE_STATUS_ARGS: readonly string[] = ["auth", "status", "--json"];

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g;

/** Hosts a Claude sign-in URL may point at. */
const LOGIN_HOSTS = ["claude.ai", "claude.com", "anthropic.com", "console.anthropic.com"];

/**
 * Find the sign-in URL in `claude auth login` output.
 *
 * SPIKE: the exact output over plain pipes (no TTY) is unconfirmed. Claude Code 2.1.x prints a
 * line like "Browser didn't open? Use the url below to sign in" followed by an
 * `https://claude.ai/oauth/authorize?...` URL. This accepts the first https URL on a Claude or
 * Anthropic host, after stripping terminal escapes.
 */
export function parseClaudeLoginUrl(output: string): string | undefined {
  const clean = output.replace(ANSI, "");
  for (const match of clean.matchAll(/https:\/\/[^\s"'<>]+/g)) {
    const candidate = match[0].replace(/[).,;]+$/, "");
    let url: URL;
    try {
      url = new URL(candidate);
    } catch {
      continue;
    }
    const host = url.hostname.toLowerCase();
    if (LOGIN_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) return url.toString();
  }
  return undefined;
}

/** Reject anything that could inject extra stdin lines or is implausibly long. */
export function sanitizeAuthCode(code: string): string {
  const trimmed = code.trim();
  if (!/^[\x21-\x7e]{4,512}$/.test(trimmed)) {
    throw new AuthFlowError(
      "That sign-in code doesn't look right. Copy it again from Claude's page.",
      "invalid_code",
    );
  }
  return trimmed;
}

interface ClaudeStatusJson {
  loggedIn?: boolean;
  authMethod?: string;
  apiProvider?: string;
  subscriptionType?: string;
}

/**
 * Map `claude auth status --json` output (exit 0 signed in, 1 signed out) to the box's answer.
 * Only a claude.ai subscription sign-in counts: an API key or a third-party provider is reported as
 * signed out, because Rift runs on the user's own plan. Email and org are never returned.
 */
export function parseClaudeAuthStatus(stdout: string): AuthStatusResult {
  let parsed: ClaudeStatusJson;
  try {
    const value: unknown = JSON.parse(stdout.trim());
    if (typeof value !== "object" || value === null) return { signedIn: false };
    parsed = value as ClaudeStatusJson;
  } catch {
    return { signedIn: false };
  }
  const method = (parsed.authMethod ?? "").toLowerCase();
  const firstParty = parsed.apiProvider === undefined || parsed.apiProvider === "firstParty";
  const apiKey = /api.?key|console|token/.test(method);
  const signedIn = parsed.loggedIn === true && firstParty && method !== "none" && !apiKey;
  if (!signedIn) return { signedIn: false };
  return parsed.subscriptionType ? { signedIn, planType: parsed.subscriptionType } : { signedIn };
}

export interface ClaudeLoginOptions {
  runtime: ProcessRuntime;
  command: string;
  env: NodeJS.ProcessEnv;
  /** How long to wait for the URL to appear. */
  urlTimeoutMs?: number | undefined;
  /** How long the whole sign-in may stay open (ADR-0016 §3: link valid ~10 minutes). */
  loginTimeoutMs?: number | undefined;
  /** How long to wait for the CLI to finish after the code is written. */
  codeTimeoutMs?: number | undefined;
}

/** One in-flight `claude auth login`. */
export class ClaudeLogin {
  private readonly proc: ChildProcess;
  private readonly output = new TextRingBuffer(16_384);
  private readonly exited: Promise<number | null>;
  private exitCode: number | null | undefined;
  private expiry: ReturnType<typeof setTimeout> | undefined;
  private codeSent = false;

  constructor(private readonly options: ClaudeLoginOptions) {
    this.proc = spawnCli(options.runtime, options.command, CLAUDE_LOGIN_ARGS, { env: options.env });
    this.exited = new Promise((resolve) => {
      this.proc.on("exit", (code: number | null) => {
        this.exitCode = code;
        resolve(code);
      });
      this.proc.on("error", () => {
        this.exitCode = null;
        resolve(null);
      });
    });
    const onData = (chunk: Buffer | string): void => this.output.write(String(chunk));
    this.proc.stdout?.on("data", onData);
    this.proc.stderr?.on("data", onData);
    this.expiry = setTimeout(() => void this.cancel(), options.loginTimeoutMs ?? 10 * 60_000);
  }

  get running(): boolean {
    return this.exitCode === undefined;
  }

  /** Resolve with the provider's sign-in URL once the CLI prints it. */
  async url(): Promise<string> {
    const deadline = Date.now() + (this.options.urlTimeoutMs ?? 30_000);
    for (;;) {
      const url = parseClaudeLoginUrl(this.output.text());
      if (url) return url;
      if (!this.running)
        throw new AuthFlowError("Claude sign-in stopped before showing a link.", "login_failed");
      if (Date.now() > deadline) {
        await this.cancel();
        throw new AuthFlowError("Claude sign-in did not show a link in time.", "login_timeout");
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  /** Write the pasted code to the CLI's stdin and wait for it to finish signing in. */
  async submitCode(code: string): Promise<void> {
    const clean = sanitizeAuthCode(code);
    if (!this.running)
      throw new AuthFlowError("This sign-in has expired. Start again.", "login_expired");
    if (this.codeSent)
      throw new AuthFlowError(
        "A code was already submitted for this sign-in.",
        "code_already_sent",
      );
    this.codeSent = true;
    this.proc.stdin?.write(`${clean}\n`);
    const finished = await settledWithin(this.exited, this.options.codeTimeoutMs ?? 60_000);
    if (!finished) {
      await this.cancel();
      throw new AuthFlowError("Claude did not confirm the sign-in in time.", "login_timeout");
    }
    this.clearExpiry();
    if (this.exitCode !== 0) {
      // The CLI's output is not echoed back: it may contain account details.
      throw new AuthFlowError(
        "Claude rejected that code. Start the sign-in again.",
        "login_failed",
      );
    }
  }

  async cancel(): Promise<void> {
    this.clearExpiry();
    if (this.running) await terminate(this.proc, this.options.runtime);
  }

  private clearExpiry(): void {
    if (this.expiry) clearTimeout(this.expiry);
    this.expiry = undefined;
  }
}
