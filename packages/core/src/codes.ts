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

/**
 * Candidate link codes in a message such as "Hi Rift! My code is K7QM-4F2X", most likely first
 * (the grouped "XXXX-XXXX" form). Ordinary words can look like codes ("tomorrow"), so callers
 * check candidates against stored hashes, at most `limit` per message.
 */
export function findLinkCodes(text: string, limit = 3): string[] {
  const grouped: string[] = [];
  const plain: string[] = [];
  // Zero-width matches so overlapping candidates ("code K7QM" and "K7QM-4F2X") are both seen.
  for (const m of text.matchAll(
    /(?<![0-9A-Za-z])(?=([0-9A-Za-z]{4})([\s-]?)([0-9A-Za-z]{4})(?![0-9A-Za-z]))/g,
  )) {
    const code = normalizeLinkCode(`${m[1] ?? ""}${m[3] ?? ""}`);
    if (!code) continue;
    (m[2] === "-" ? grouped : plain).push(code);
  }
  return [...new Set([...grouped, ...plain])].slice(0, limit);
}
