import type { Person } from "./model.js";

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const digits = (phone: string) => phone.replace(/^\+/, "");

/**
 * People @-mentioned in `text`, by display name ("@Priya", longest names first so "@Ravi (driver)"
 * wins over "@Ravi") or by number ("@99910000001", how WhatsApp writes mentions on the wire).
 */
export function parseMentions(text: string, candidates: readonly Person[]): string[] {
  const found = new Set<string>();
  let rest = text;
  const byName = candidates.toSorted((a, b) => b.name.length - a.name.length);
  for (const p of byName) {
    const re = new RegExp(`(^|[^\\w@])@${escape(p.name)}(?![\\w])`, "gi");
    if (re.test(rest)) {
      found.add(p.id);
      rest = rest.replace(re, "$1");
    }
  }
  for (const p of candidates) {
    const re = new RegExp(`(^|[^\\w@])@\\+?${digits(p.phone)}(?!\\d)`);
    if (re.test(text)) found.add(p.id);
  }
  return [...found];
}

/** Display text → wire text: "@Priya" becomes "@99910000001", as WhatsApp sends mentions. */
export function toWireText(text: string, mentioned: readonly Person[]): string {
  let out = text;
  const byName = mentioned.toSorted((a, b) => b.name.length - a.name.length);
  for (const p of byName) {
    out = out.replace(
      new RegExp(`(^|[^\\w@])@${escape(p.name)}(?![\\w])`, "gi"),
      `$1@${digits(p.phone)}`,
    );
  }
  return out;
}

/** Wire text → display text: "@99910000001" becomes "@Priya". */
export function fromWireText(text: string, mentioned: readonly Person[]): string {
  let out = text;
  for (const p of mentioned) {
    out = out.replace(new RegExp(`@\\+?${digits(p.phone)}(?!\\d)`, "g"), `@${p.name}`);
  }
  return out;
}
