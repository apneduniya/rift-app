/**
 * Secret redaction for everything that leaves the browser runner (ADR-0018 §3): status, extracted
 * items, errors and logs. The runner registers every secret it handles in a task; any outgoing
 * payload containing one (as typed, URL-encoded, base64 or JSON-escaped) is blocked, not just
 * masked, so a page that reflects a password can never smuggle it out.
 */
export class SecretLeak extends Error {
  constructor() {
    super("Blocked: the output contained a saved secret.");
    this.name = "SecretLeak";
  }
}

const MIN_SECRET = 3;

export class SecretRedactor {
  private readonly needles = new Set<string>();

  /** Registers a secret (and its common encodings). Very short values are ignored. */
  add(secret: string): void {
    if (secret.length < MIN_SECRET) return;
    for (const v of [
      secret,
      encodeURIComponent(secret),
      JSON.stringify(secret).slice(1, -1),
      Buffer.from(secret, "utf8").toString("base64").replace(/=+$/, ""),
    ])
      if (v.length >= MIN_SECRET) this.needles.add(v);
  }

  get size(): number {
    return this.needles.size;
  }

  /** Whether `text` contains any registered secret (case-sensitive and lower-cased). */
  contains(text: string): boolean {
    const lower = text.toLowerCase();
    for (const n of this.needles)
      if (text.includes(n) || lower.includes(n.toLowerCase())) return true;
    return false;
  }

  /** Replaces every registered secret in `text` with `[redacted]`. */
  redact(text: string): string {
    let out = text;
    for (const n of [...this.needles].toSorted((a, b) => b.length - a.length))
      out = out.split(n).join("[redacted]");
    return out;
  }

  /** Throws {@link SecretLeak} if the serialised value contains a secret; returns it otherwise. */
  assertClean<T>(value: T): T {
    if (this.contains(typeof value === "string" ? value : (JSON.stringify(value) ?? "")))
      throw new SecretLeak();
    return value;
  }

  /** Forgets every secret (end of task). */
  clear(): void {
    this.needles.clear();
  }
}
