/*
 * Derived from rocky-proxy `codex/src/auth.ts` (Apache-2.0).
 * Copyright 2026 General Action, Inc. and rocky-proxy contributors.
 * Modified for Rift: only the ChatGPT device-code sign-in remains (no API key, no localhost browser
 * callback, no `chatgptAuthTokens`); status returns signed-in and plan type, never the email; one
 * short-lived app-server per call instead of a cached connection; the login app-server is stopped
 * when the login completes or expires.
 * Licensed under the Apache License, Version 2.0; see LICENSE in this package.
 */
import { AuthFlowError } from "../core/errors.js";
import type { AuthStatusResult } from "../core/types.js";
import type { CodexRpcClient } from "./jsonrpc.js";
import type {
  AccountLoginCompletedNotification,
  DeviceCodeLoginResponse,
  GetAccountResponse,
} from "./protocol.js";

/** Only a ChatGPT plan sign-in counts; an API key in CODEX_HOME is not the user's plan. */
export function accountToStatus(response: GetAccountResponse): AuthStatusResult {
  const account = response.account;
  if (account?.type !== "chatgpt") return { signedIn: false };
  return account.planType ? { signedIn: true, planType: account.planType } : { signedIn: true };
}

/** An in-flight device-code sign-in, holding the app-server that polls OpenAI. */
export class CodexDeviceLogin {
  private expiry: ReturnType<typeof setTimeout> | undefined;
  readonly completed: Promise<boolean>;
  private settle: (ok: boolean) => void = () => undefined;

  private constructor(
    private readonly client: CodexRpcClient,
    readonly loginId: string,
    timeoutMs: number,
  ) {
    this.completed = new Promise((resolve) => {
      this.settle = resolve;
    });
    this.expiry = setTimeout(() => void this.cancel(), timeoutMs);
    void client.waitForExit().then(() => this.settle(false));
  }

  /** Call `account/login/start {type: chatgptDeviceCode}` on an initialized client. */
  static async start(
    client: CodexRpcClient,
    timeoutMs: number,
  ): Promise<{ login: CodexDeviceLogin; url: string; userCode: string }> {
    let login: CodexDeviceLogin | undefined;
    const early: AccountLoginCompletedNotification[] = [];
    client.onNotification((method, params) => {
      if (method !== "account/login/completed") return;
      const note = params as AccountLoginCompletedNotification;
      if (login) login.onCompleted(note);
      else early.push(note);
    });
    const res = await client.request<DeviceCodeLoginResponse>("account/login/start", {
      type: "chatgptDeviceCode",
    });
    if (res?.type !== "chatgptDeviceCode" || !res.verificationUrl || !res.userCode) {
      throw new AuthFlowError("Codex did not return a sign-in code.", "login_failed");
    }
    login = new CodexDeviceLogin(client, res.loginId, timeoutMs);
    for (const note of early) login.onCompleted(note);
    return { login, url: res.verificationUrl, userCode: res.userCode };
  }

  private onCompleted(note: AccountLoginCompletedNotification): void {
    if (note.loginId !== null && note.loginId !== this.loginId) return;
    this.settle(note.success);
    void this.cancel();
  }

  async cancel(): Promise<void> {
    if (this.expiry) clearTimeout(this.expiry);
    this.expiry = undefined;
    this.settle(false);
    await this.client.close();
  }
}
