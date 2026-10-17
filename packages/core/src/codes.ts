import { randomInt } from "node:crypto";

/** Crockford base32: no I, L, O or U, so codes read aloud cleanly. */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/**
 * Reverse-OTP code for linking WhatsApp (ADR-0015): 8 Crockford base32 characters = 40 bits,
 * shown as two groups of four ("K7QM-4F2X").
 */
export function generateLinkCode(): string {
  let code = "";
  for (let i = 0; i < 8; i++) code += ALPHABET[randomInt(ALPHABET.length)];
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/**
 * Canonical form for lookup: upper case, separators removed, and the Crockford aliases
 * (I and L read as 1, O as 0) folded. Returns null if anything else remains.
 */
export function normalizeLinkCode(input: string): string | null {
  const folded = input.toUpperCase().replace(/[\s-]/g, "").replace(/[IL]/g, "1").replace(/O/g, "0");
  if (folded.length !== 8) return null;
  for (const ch of folded) if (!ALPHABET.includes(ch)) return null;
  return folded;
}

/** Shown before the code in the WhatsApp message ("OT-K7QM-4F2X"); never part of what is hashed. */
export const LINK_CODE_PREFIX = "OT";

/** "K7QM-4F2X" → "OT-K7QM-4F2X", the form people see and send. */
export function displayLinkCode(code: string): string {
  return `${LINK_CODE_PREFIX}-${code}`;
}

/** The prefilled WhatsApp message that links a number (Otie MVP scope, Part 6 A). */
export function linkCodeMessage(code: string): string {
  return `Hi Otie, link my family. Code ${displayLinkCode(code)}`;
}

/** Does this message look like someone sending a link code (so a miss deserves an answer)? */
export function looksLikeLinkMessage(text: string): boolean {
  return /link my family/i.test(text) || PREFIXED.test(text);
}

const PREFIXED = /(?<![0-9A-Za-z])OT[\s-]?([0-9A-Za-z]{4})[\s-]?([0-9A-Za-z]{4})(?![0-9A-Za-z])/i;

/**
 * Candidate link codes in a message such as "Hi Otie, link my family. Code OT-K7QM-4F2X", most
 * likely first: the "OT-" form, then the grouped "XXXX-XXXX" form (older "Hi Rift! My code is
 * K7QM-4F2X" messages), then plain 8-character words. Ordinary words can look like codes
 * ("tomorrow"), so callers check candidates against stored hashes, at most `limit` per message.
 */
export function findLinkCodes(text: string, limit = 3): string[] {
  const prefixed: string[] = [];
  const grouped: string[] = [];
  const plain: string[] = [];
  for (const m of text.matchAll(new RegExp(PREFIXED.source, "gi"))) {
    const code = normalizeLinkCode(`${m[1] ?? ""}${m[2] ?? ""}`);
    if (code) prefixed.push(code);
  }
  // Zero-width matches so overlapping candidates ("code K7QM" and "K7QM-4F2X") are both seen.
  for (const m of text.matchAll(
    /(?<![0-9A-Za-z])(?=([0-9A-Za-z]{4})([\s-]?)([0-9A-Za-z]{4})(?![0-9A-Za-z]))/g,
  )) {
    const code = normalizeLinkCode(`${m[1] ?? ""}${m[3] ?? ""}`);
    if (!code) continue;
    (m[2] === "-" ? grouped : plain).push(code);
  }
  return [...new Set([...prefixed, ...grouped, ...plain])].slice(0, limit);
}
