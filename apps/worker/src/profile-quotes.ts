import type { ProfileSourceQuote } from "@rift/db";
import type { ScanDigest } from "@rift/tools";
import { escapeUntrusted } from "./fence.js";

/**
 * The profile scan's quote check (ADR-0023 §5). The model's evidence quote must be copied from a
 * source the item cites; code can only check that while the previews are still in memory, in
 * the worker's read-and-extract step. A quote is kept on each cited source whose own text
 * contains it (whitespace, case and Unicode compatibility forms aside) and dropped everywhere
 * else. Sources and candidates are never dropped here: the toolhost already checked the refs.
 */
const normalise = (s: string) => s.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();

const key = (type: string, account: string, id: string) =>
  `${type}\n${account.trim().toLowerCase()}\n${id}`;

/**
 * Each source's fields as the model saw them (escaped, as in the prompt) and as read: a quote
 * must sit inside one field, not across the separators the prompt adds between them.
 */
export function sourceTexts(digest: ScanDigest): Map<string, string[]> {
  const texts = new Map<string, string[]>();
  const add = (k: string, fields: Array<string | null>) =>
    texts.set(
      k,
      fields
        .filter((f): f is string => !!f)
        .flatMap((f) => [normalise(f), normalise(escapeUntrusted(f))]),
    );
  for (const m of digest.mails) add(key("mail", m.account, m.id), [m.from, m.subject, m.preview]);
  for (const e of digest.events) add(key("event", e.account, e.id), [e.title, e.location]);
  return texts;
}

export interface QuoteChange {
  source: ProfileSourceQuote;
  quote: string | null;
}

/** The quote changes that leave only genuine quotes, each on the source(s) it came from. */
export function checkQuotes(
  sources: readonly ProfileSourceQuote[],
  digest: ScanDigest,
): QuoteChange[] {
  const texts = sourceTexts(digest);
  const claimed = new Map<string, string[]>();
  for (const s of sources) {
    if (s.quote === null) continue;
    const list = claimed.get(s.candidateId) ?? [];
    if (!list.includes(s.quote)) list.push(s.quote);
    claimed.set(s.candidateId, list);
  }
  const changes: QuoteChange[] = [];
  for (const s of sources) {
    const quotes = claimed.get(s.candidateId) ?? [];
    const fields = texts.get(key(s.sourceType, s.account, s.sourceId)) ?? [];
    const genuine =
      quotes.find((q) => {
        const n = normalise(q);
        return n.length > 0 && fields.some((f) => f.includes(n));
      }) ?? null;
    if (genuine !== s.quote) changes.push({ source: s, quote: genuine });
  }
  return changes;
}
