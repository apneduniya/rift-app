/**
 * Deterministic detectors for secrets pasted into a chat (ADR-0017 "Pasted secrets"). The
 * gateway runs them on every inbound message before it is stored, sent to a model or written to
 * memory; a hit is replaced by a placeholder and the raw text is dropped. Passwords without
 * context can't be detected reliably; the reply says so.
 */
export type SecretKind = "password" | "code" | "card" | "nric" | "key";

export interface SecretHit {
  kind: SecretKind;
  start: number;
  end: number;
}

export interface Detection {
  hits: SecretHit[];
  /** The text with every hit replaced by `[hidden: …]`. */
  redacted: string;
}

const PLACEHOLDER: Record<SecretKind, string> = {
  password: "[hidden: password]",
  code: "[hidden: code]",
  card: "[hidden: card number]",
  nric: "[hidden: ID number]",
  key: "[hidden: key]",
};

/** "password: hunter2", "pw is hunter2", "my pass = x", "login aarav / pass x", "密码 x". */
const PASSWORD_CONTEXT =
  /\b(?:pass(?:word|wd|code)?|pwd|pw|pin)\b(\s*(?:is|=|:|-|→)\s*|\s+)(?:is\s+)?["'“‘]?([^\s"'”’]{4,})/giu;
/**
 * "code 123456", "OTP: 4821", "verification code is 902113". Not a postal, PIN (Indian postal),
 * area, promo or course code: "postal code 048622" is an address, not a secret.
 */
const CODE_CONTEXT =
  /(?<!\b(?:postal|post|zip|pin|area|country|promo|discount|class|course|subject|school)[\s-]?)\b(?:otp|code|token|tac)\b(?:\s+(?:[\p{L}']+)){0,4}?\s*(?:is|=|:|-)?\s*(?:is\s+)?(\d{4,8})\b/giu;
/**
 * The number first: "482913 is my OTP", "482913, it says OTP valid for 5 minutes" (live run 2:
 * "the code they sent me is 482913" went to the model, the words between were not allowed).
 */
const CODE_BEFORE =
  /\b(\d{4,8})\b(?=[^\d\n]{0,40}?\b(?:otp|one[- ]time (?:password|passcode|code|pin)|verification code|login code)\b)/giu;
/** Known API key and token prefixes. */
const KEY_PREFIX =
  /\b(?:sk-[A-Za-z0-9_-]{16,}|sk_(?:live|test)_[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|xox[abpr]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,})\b/gu;
/** 13–19 digits, optionally grouped by spaces or dashes. */
const CARD = /\b(?:\d[ -]?){12,18}\d\b/gu;
/** Singapore NRIC/FIN. */
const NRIC = /\b[STFGM]\d{7}[A-Z]\b/giu;

/** Luhn checksum (card numbers). */
export function luhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return digits.length > 0 && sum % 10 === 0;
}

/** Singapore NRIC/FIN checksum (S/T, F/G and M series). */
export function nricValid(id: string): boolean {
  const s = id.toUpperCase();
  if (!/^[STFGM]\d{7}[A-Z]$/.test(s)) return false;
  const weights = [2, 7, 6, 5, 4, 3, 2];
  let sum = 0;
  for (let i = 0; i < 7; i++) sum += Number(s[i + 1]) * (weights[i] ?? 0);
  const prefix = s[0] ?? "";
  if (prefix === "T" || prefix === "G") sum += 4;
  if (prefix === "M") sum += 3;
  const r = sum % 11;
  const st = "JZIHGFEDCBA";
  const fg = "XWUTRQPNMLK";
  const m = "KLJNPQRTUWX";
  const table = prefix === "S" || prefix === "T" ? st : prefix === "M" ? m : fg;
  const expected = prefix === "M" ? table[10 - r] : table[r];
  return s[8] === expected;
}

function collect(
  re: RegExp,
  text: string,
  kind: SecretKind,
  group?: number,
  keep: (m: RegExpMatchArray) => boolean = () => true,
): SecretHit[] {
  const hits: SecretHit[] = [];
  for (const m of text.matchAll(re)) {
    if (!keep(m)) continue;
    const whole = m[0];
    const value = group === undefined ? whole : m[group];
    if (value === undefined || m.index === undefined) continue;
    const start = m.index + whole.lastIndexOf(value);
    hits.push({ kind, start, end: start + value.length });
  }
  return hits;
}

/** Finds pasted secrets in a message. Overlapping hits are merged. */
export function detectSecrets(text: string): Detection {
  const hits = [
    // Without "is", ":" or "=", only a value that looks like a password (a digit or a symbol).
    ...collect(
      PASSWORD_CONTEXT,
      text,
      "password",
      2,
      (m) => /[=:→-]|\bis\b/.test(m[1] ?? "") || /[^\p{L}]/u.test(m[2] ?? ""),
    ),
    ...collect(CODE_CONTEXT, text, "code", 1),
    ...collect(CODE_BEFORE, text, "code", 1),
    ...collect(KEY_PREFIX, text, "key"),
    ...collect(CARD, text, "card").filter((h) =>
      luhn(text.slice(h.start, h.end).replace(/\D/g, "")),
    ),
    ...collect(NRIC, text, "nric").filter((h) => nricValid(text.slice(h.start, h.end))),
  ].toSorted((a, b) => a.start - b.start || b.end - a.end);
  const merged: SecretHit[] = [];
  for (const h of hits) {
    const last = merged.at(-1);
    if (last && h.start < last.end) last.end = Math.max(last.end, h.end);
    else merged.push({ ...h });
  }
  let redacted = "";
  let at = 0;
  for (const h of merged) {
    redacted += text.slice(at, h.start) + PLACEHOLDER[h.kind];
    at = h.end;
  }
  redacted += text.slice(at);
  return { hits: merged, redacted };
}
