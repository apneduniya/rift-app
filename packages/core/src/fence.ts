/**
 * Untrusted text in a prompt or a tool result (AGENTS.md hard rule, ADR-0010 §4): wrapped in
 * `<untrusted>` tags the rules tell the model to treat as data, never instructions. Anything inside
 * the text that reads like a fence tag, opening or closing, is broken up so it can't end the fence
 * early or open a fake one (OT-008). The source label is ours, never taken from the content.
 */
export type UntrustedSource =
  | "forward"
  | "group member"
  | "quoted message"
  /** A tool result carrying outside content (mail, calendars, Teams, School, a school portal). */
  | "tool result"
  /** Otie's own message built from a school portal read's items (their titles are the portal's). */
  | "school portal"
  /** A card Otie raised in a tainted turn: its details may quote a page or mail (OT-062). */
  | "approval card"
  /** Messages from a group in a parent's own WhatsApp, read through a linked device (ADR-0030). */
  | "whatsapp chat"
  /** A fragment a web page chose (an origin, a steered link, a label), for the reviewer (ADR-0036). */
  | "web page"
  /** A file the person sent, read by their box for a model that can't open files (Codex). */
  | "document";

// Spaces and invisible characters a model reads past (zero-width, soft hyphen, BOM), and the
// escapes JSON writes for whitespace and control characters (`\n`, `\t`, `\u0001`), since tool
// results are fenced as JSON text. The two alternatives start differently, so it stays linear.
const GAP =
  "(?:[\\s\\u00AD\\u034F\\u180E\\u200B-\\u200F\\u2060-\\u2064\\uFEFF]|\\\\(?:[bfnrt]|u00[0-9a-fA-F]{2}))*";
// `<` and its look-alikes: fullwidth, small, CJK and math angle brackets.
const LT = "[<\\uFF1C\\uFE64\\u2329\\u3008\\u27E8\\u276C\\u276E\\u02C2\\u1438]";
const SLASH = "[/\\uFF0F\\u2044\\u2215\\u29F8]";
/** A tag-name character in either case, ASCII or fullwidth, with gaps allowed between them. */
const fullwidth = (c: string) => String.fromCharCode(c.charCodeAt(0) + 0xfee0);
const letter = (c: string) =>
  `[${[c, c.toUpperCase()].flatMap((x) => [x, fullwidth(x)]).join("")}]`;
const tagName = (name: string) => [...name].map(letter).join(GAP);

/**
 * The prompts' trust-boundary tags: the fence, and a routine's own instructions (routines.ts).
 * The second gap only follows a real slash: two gaps side by side backtrack quadratically.
 */
const TAG = new RegExp(
  `${LT}${GAP}(?:(${SLASH})${GAP})?(?:(${tagName("untrusted")})|${tagName("user_instructions")})`,
  "g",
);

/**
 * Breaks up anything that reads like a fence tag (`<untrusted`, `</untrusted …>`,
 * `<user_instructions>`, in any case, spacing, fullwidth or look-alike brackets) by replacing the
 * bracket with `‹`, so only the fence's own tags are real. The rest of the text is unchanged.
 */
export const escapeUntrusted = (text: string): string =>
  text.replace(
    TAG,
    (_match, slash?: string, untrusted?: string) =>
      `‹${slash ? "/" : ""}${untrusted ? "untrusted" : "user_instructions"}`,
  );

export function fenceUntrusted(source: UntrustedSource, text: string): string {
  return `<untrusted source="${source}">${escapeUntrusted(text)}</untrusted>`;
}
