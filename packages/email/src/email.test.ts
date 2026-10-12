import { createHmac, randomBytes } from "node:crypto";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Resend } from "resend";
import { describe, expect, it, vi } from "vitest";
import {
  classify,
  DevOutbox,
  EmailSendError,
  pickSender,
  readUnsubscribeToken,
  ResendSender,
  setupReminderEmail,
  signInCodeEmail,
  unsubscribeToken,
  unsubscribeUrl,
  verifyResendWebhook,
  WebhookSignatureError,
} from "./index.js";

describe("templates", () => {
  it("sign-in code: the exact line, in text and HTML, and nothing but 6 digits", () => {
    const m = signInCodeEmail({ to: "maya@example.com", code: "123456", minutes: 10 });
    expect(m.text).toContain("Your Rift code is 123456. It expires in 10 minutes.");
    expect(m.html).toContain("123456");
    expect(m.html).toContain('name="viewport"');
    expect(m.subject).toBe("Your Rift code is 123456");
    expect(() => signInCodeEmail({ to: "x@example.com", code: "<b>1</b>", minutes: 10 })).toThrow();
  });

  it("setup reminder: resume link through sign-in, one-click unsubscribe headers, escaped name", () => {
    const m = setupReminderEmail({
      to: "maya@example.com",
      firstName: "<Maya>",
      resumeUrl: "https://app.example.com/signin",
      unsubscribeUrl: "https://app.example.com/email/unsubscribe?t=abc",
      seq: 1,
    });
    expect(m.headers).toEqual({
      "List-Unsubscribe": "<https://app.example.com/email/unsubscribe?t=abc>",
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
    expect(m.html).toContain("&lt;Maya&gt;");
    expect(m.html).not.toContain("<Maya>");
    expect(m.html).toContain('href="https://app.example.com/signin"');
    expect(m.text).toContain("Stop reminders: https://app.example.com/email/unsubscribe?t=abc");
    expect(
      setupReminderEmail({ ...m, firstName: null, resumeUrl: "u", unsubscribeUrl: "v", seq: 2 })
        .text,
    ).toContain("last reminder");
  });
});

describe("senders", () => {
  it("Resend: sends through the SDK with an idempotency key and a category tag", async () => {
    const send = vi.fn(async () => ({ data: { id: "em_1" }, error: null }));
    const client = { emails: { send } } as unknown as Resend;
    const sender = new ResendSender("re_test", "Rift <hello@rift.example.com>", client);
    const msg = signInCodeEmail({ to: "maya@example.com", code: "654321", minutes: 10 });
    expect(await sender.send({ ...msg, idempotencyKey: "k1" })).toEqual({ id: "em_1" });
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        from: "Rift <hello@rift.example.com>",
        to: "maya@example.com",
        tags: [{ name: "category", value: "sign_in_code" }],
      }),
      { idempotencyKey: "k1" },
    );
  });

  it("Resend: a failure throws without the message content", async () => {
    const client = {
      emails: {
        send: async () => ({ data: null, error: { name: "validation_error", message: "x" } }),
      },
    } as unknown as Resend;
    const sender = new ResendSender("re_test", "Rift <hello@rift.example.com>", client);
    const err = await sender
      .send(signInCodeEmail({ to: "maya@example.com", code: "111222", minutes: 10 }))
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EmailSendError);
    expect(String(err)).not.toContain("111222");
  });

  it("dev outbox: keeps messages and writes files, never to the console", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rift-outbox-"));
    const log = vi.spyOn(process.stdout, "write");
    const outbox = new DevOutbox(dir);
    await outbox.send(signInCodeEmail({ to: "maya@example.com", code: "333444", minutes: 10 }));
    expect(outbox.entries[0]?.text).toContain("333444");
    expect((await readdir(dir)).toSorted()).toHaveLength(2);
    const txt = (await readdir(dir)).find((f) => f.endsWith(".txt"));
    expect(await readFile(join(dir, txt ?? ""), "utf8")).toContain("To: maya@example.com");
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it("picks Resend with a key, the dev outbox without one, and nothing in production", () => {
    expect(pickSender({ resendApiKey: "re_x", from: "a", production: true })?.kind).toBe("resend");
    expect(pickSender({ resendApiKey: undefined, from: "a", production: false })?.kind).toBe("dev");
    expect(pickSender({ resendApiKey: undefined, from: "a", production: true })).toBeNull();
  });
});

describe("Resend webhooks", () => {
  const secretBytes = randomBytes(24);
  const secret = `whsec_${secretBytes.toString("base64")}`;
  const sign = (id: string, ts: string, payload: string) =>
    `v1,${createHmac("sha256", secretBytes).update(`${id}.${ts}.${payload}`).digest("base64")}`;
  const bounce = JSON.stringify({
    type: "email.bounced",
    created_at: new Date().toISOString(),
    data: { email_id: "em_1", to: ["maya@example.com"], bounce: { type: "Permanent" } },
  });

  it("accept a correctly signed bounce and name the address", () => {
    const ts = String(Math.floor(Date.now() / 1000));
    const event = verifyResendWebhook({
      payload: bounce,
      headers: { id: "msg_1", timestamp: ts, signature: sign("msg_1", ts, bounce) },
      secret,
      apiKey: "re_test",
    });
    expect(event).toEqual({
      kind: "undeliverable",
      reason: "bounce",
      addresses: ["maya@example.com"],
    });
  });

  it("refuse a bad signature, a tampered body, an old timestamp or missing headers", () => {
    const ts = String(Math.floor(Date.now() / 1000));
    const old = String(Math.floor(Date.now() / 1000) - 3600);
    const cases = [
      { id: "msg_1", timestamp: ts, signature: "v1,AAAA" },
      { id: "msg_1", timestamp: ts, signature: sign("msg_1", ts, `${bounce} `) },
      { id: "msg_1", timestamp: old, signature: sign("msg_1", old, bounce) },
      { id: null, timestamp: ts, signature: sign("msg_1", ts, bounce) },
    ];
    for (const headers of cases)
      expect(() =>
        verifyResendWebhook({ payload: bounce, headers, secret, apiKey: "re_test" }),
      ).toThrow(WebhookSignatureError);
  });

  it("treat hard bounces, complaints and suppressions as undeliverable, not soft bounces", () => {
    const to = ["maya@example.com"];
    expect(classify({ type: "email.complained", data: { to } })).toMatchObject({
      reason: "complaint",
    });
    expect(classify({ type: "email.suppressed", data: { to } })).toMatchObject({
      reason: "suppressed",
    });
    expect(
      classify({ type: "email.bounced", data: { to, bounce: { type: "Transient" } } }),
    ).toEqual({ kind: "ignored" });
    expect(classify({ type: "email.delivered", data: { to } })).toEqual({ kind: "ignored" });
  });
});

describe("unsubscribe links", () => {
  const key = "test-only-email-link-key-0123456789abcdef";
  const user = "01890a5d-ac96-774b-bcce-b302099a8057";

  it("name the user, and only with the right key and an untouched token", () => {
    const t = unsubscribeToken(user, key);
    expect(readUnsubscribeToken(t, key)).toBe(user);
    expect(readUnsubscribeToken(t, `${key}x`)).toBeNull();
    const other = "01890a5d-ac96-774b-bcce-b302099a8058";
    const [, sig] = t.split(".");
    expect(
      readUnsubscribeToken(`${Buffer.from(other).toString("base64url")}.${sig}`, key),
    ).toBeNull();
    expect(readUnsubscribeToken("garbage", key)).toBeNull();
    expect(readUnsubscribeToken(null, key)).toBeNull();
    expect(unsubscribeUrl("https://app.example.com/", user, key)).toBe(
      `https://app.example.com/api/email/unsubscribe?t=${t}`,
    );
  });
});
