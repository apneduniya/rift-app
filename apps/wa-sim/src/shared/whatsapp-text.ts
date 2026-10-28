/**
 * WhatsApp's message formatting, as the phone app shows it: *bold*, _italic_, ~strike~,
 * `inline code`, ```monospace blocks``` and tappable links. Otie's replies use these
 * (`renderWhatsApp`), so the simulator shows them the way a person would see them.
 *
 * The rules follow the app: an opening marker sits at the start or after a space or bracket, the
 * text inside doesn't start or end with a space, the closing marker is followed by the end, a
 * space or punctuation, and nothing spans a line. Links are found first, so a URL's `_` or `*`
 * never turns into formatting.
 */
export type Span =
  | { kind: "text"; text: string }
  | { kind: "link"; text: string; href: string }
  | { kind: "code" | "mono"; text: string }
  | { kind: "bold" | "italic" | "strike"; children: Span[] };

const MARK: Record<string, "bold" | "italic" | "strike"> = {
  "*": "bold",
  _: "italic",
  "~": "strike",
};
const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<]*[^\s<.,:;"'!?)\]}]/gi;
/** What may come before an opening marker, and after a closing one. */
const BEFORE = /[\s([{"'>]/;
const AFTER = /[\s.,!?;:)\]}"']/;

const isMark = (c: string | undefined) => c !== undefined && (c in MARK || c === "`");

export function parseWhatsApp(text: string): Span[] {
  // ```blocks``` first: nothing inside them is formatted.
  return text
    .split(/```([\s\S]+?)```/)
    .flatMap((part, i) => (i % 2 === 1 ? [{ kind: "mono" as const, text: part }] : links(part)));
}

function links(text: string): Span[] {
  const out: Span[] = [];
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    if (m.index > last) out.push(...inline(text.slice(last, m.index)));
    const url = m[0];
    out.push({ kind: "link", text: url, href: /^www\./i.test(url) ? `https://${url}` : url });
    last = m.index + url.length;
  }
  if (last < text.length) out.push(...inline(text.slice(last)));
  return out;
}

/** The closing marker for the one at `i`, or -1. */
function closing(text: string, i: number, mark: string): number {
  if (/\s/.test(text[i + 1] ?? " ")) return -1;
  for (let j = text.indexOf(mark, i + 2); j !== -1; j = text.indexOf(mark, j + 1)) {
    if (text.slice(i + 1, j).includes("\n")) return -1;
    const next = text[j + 1];
    if (!/\s/.test(text[j - 1] ?? " ") && (next === undefined || AFTER.test(next) || isMark(next)))
      return j;
  }
  return -1;
}

function inline(text: string): Span[] {
  const out: Span[] = [];
  let plain = "";
  for (let i = 0; i < text.length;) {
    const ch = text[i] ?? "";
    const prev = text[i - 1];
    const opens = isMark(ch) && (prev === undefined || BEFORE.test(prev) || isMark(prev));
    const j = opens ? closing(text, i, ch) : -1;
    if (j === -1) {
      plain += ch;
      i++;
      continue;
    }
    if (plain) out.push({ kind: "text", text: plain });
    plain = "";
    const inner = text.slice(i + 1, j);
    const kind = MARK[ch];
    out.push(kind ? { kind, children: inline(inner) } : { kind: "code", text: inner });
    i = j + 1;
  }
  if (plain) out.push({ kind: "text", text: plain });
  return out;
}

const flat = (spans: Span[]): string =>
  spans.map((s) => ("children" in s ? flat(s.children) : s.text)).join("");

/** The text with the markers taken out, as the chat list shows a message. */
export function plainWhatsApp(text: string): string {
  return flat(parseWhatsApp(text));
}
