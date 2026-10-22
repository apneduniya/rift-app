/**
 * Untrusted text in a prompt or a tool result (AGENTS.md hard rule, ADR-0010 §4): wrapped in
 * `<untrusted>` tags the rules tell the model to treat as data, never instructions. A closing tag
 * inside the text (any case or spacing) is broken up so it can't end the fence early. The source
 * label is ours, never taken from the content.
 */
export type UntrustedSource =
  | "forward"
  | "group member"
  | "quoted message"
  /** A tool result carrying outside content (mail, calendars, Teams, School, a school portal). */
  | "tool result"
  /** Otie's own message built from a school portal read's items (their titles are the portal's). */
  | "school portal"
  /** Messages from a group in a parent's own WhatsApp, read through a linked device (ADR-0029). */
  | "whatsapp chat";

export const escapeUntrusted = (text: string): string =>
  text.replace(/<\s*\/\s*untrusted\s*>/gi, "<\\/untrusted>");

export function fenceUntrusted(source: UntrustedSource, text: string): string {
  return `<untrusted source="${source}">${escapeUntrusted(text)}</untrusted>`;
}
