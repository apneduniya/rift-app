import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Resend } from "resend";

/**
 * Sending email (Resend, decided 2026-10-12). Callers build a message from a template and hand it
 * to an `EmailSender`; nothing else knows which provider is behind it. Never log a message: it
 * can hold a sign-in code.
 */
export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
  /** Extra headers, e.g. RFC 8058 List-Unsubscribe. */
  headers?: Record<string, string>;
  /** Same key → sent at most once (Resend keeps keys for 24 hours). */
  idempotencyKey?: string;
  /** Category for the provider's dashboard, e.g. "sign_in_code". No personal data. */
  category: string;
}

export interface EmailSender {
  /** "dev": nothing leaves the machine; the message goes to the dev outbox. */
  readonly kind: "resend" | "dev";
  send(message: EmailMessage): Promise<{ id: string }>;
}

export class EmailSendError extends Error {}

/** Resend, through the official SDK. `from` is e.g. "Rift <hello@rift.example.com>". */
export class ResendSender implements EmailSender {
  readonly kind = "resend";
  readonly #client: Resend;

  constructor(
    apiKey: string,
    private readonly from: string,
    client?: Resend,
  ) {
    this.#client = client ?? new Resend(apiKey);
  }

  async send(message: EmailMessage): Promise<{ id: string }> {
    const { data, error } = await this.#client.emails.send(
      {
        from: this.from,
        to: message.to,
        subject: message.subject,
        html: message.html,
        text: message.text,
        ...(message.headers ? { headers: message.headers } : {}),
        tags: [{ name: "category", value: message.category }],
      },
      message.idempotencyKey ? { idempotencyKey: message.idempotencyKey } : undefined,
    );
    // The provider's error names the failure, never the message content.
    if (error || !data) throw new EmailSendError(`email not sent: ${error?.name ?? "no response"}`);
    return { id: data.id };
  }
}

export interface OutboxEntry extends EmailMessage {
  id: string;
  at: Date;
}

/**
 * Development only: keeps the last messages in memory and, if `dir` is set, writes each one as
 * `.html` + `.txt` files there. Never prints to the console (codes must not reach logs).
 */
export class DevOutbox implements EmailSender {
  readonly kind = "dev";
  readonly entries: OutboxEntry[] = [];
  #seq = 0;

  constructor(private readonly dir: string | null = null) {}

  async send(message: EmailMessage): Promise<{ id: string }> {
    const at = new Date();
    const id = `dev-${at.getTime()}-${++this.#seq}`;
    this.entries.unshift({ ...message, id, at });
    this.entries.length = Math.min(this.entries.length, 50);
    if (this.dir) {
      await mkdir(this.dir, { recursive: true, mode: 0o700 });
      const base = join(this.dir, `${id}-${message.category}`);
      const meta = `To: ${message.to}\nSubject: ${message.subject}\n${Object.entries(
        message.headers ?? {},
      )
        .map(([k, v]) => `${k}: ${v}\n`)
        .join("")}\n`;
      await writeFile(`${base}.txt`, meta + message.text, { mode: 0o600 });
      await writeFile(`${base}.html`, message.html, { mode: 0o600 });
    }
    return { id };
  }
}
