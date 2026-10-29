import type { Choice, OutboundMessage } from "./types.js";

/**
 * WhatsApp text for a message: choices become a numbered list the user can answer with digits,
 * which works on every client (ADR-0002 §6).
 */
export function renderWhatsApp(message: OutboundMessage): string {
  const choices = message.choices ?? [];
  const footer = message.footer ? `\n\n${message.footer}` : "";
  const text = whatsAppFormatting(message.text);
  if (choices.length === 0) return `${text}${footer}`;
  const hint = message.multiSelect
    ? "Reply with the numbers you want (like 1 3), or 'all' or 'none'."
    : "Reply with a number.";
  // The model sometimes lists the options itself, in fuller words, as 1 to n in the same order:
  // keep its list rather than repeat it with the choices' short labels.
  if (endsWithNumberedList(text, choices.length)) return `${text}\n\n${hint}${footer}`;
  const lines = choices.map((c, i) => `${i + 1}. ${c.label}`);
  return `${text}\n\n${lines.join("\n")}\n\n${hint}${footer}`;
}

/** Does the text end with exactly the lines "1. …" to "n. …"? */
function endsWithNumberedList(text: string, n: number): boolean {
  const lines = text.trimEnd().split("\n");
  if (lines.length < n) return false;
  const tail = lines.slice(-n);
  const before = lines[lines.length - n - 1];
  return (
    tail.every((line, i) => new RegExp(`^\\s*${i + 1}[.)]\\s+\\S`).test(line)) &&
    !(before !== undefined && /^\s*\d+[.)]\s/.test(before))
  );
}

/**
 * Markdown the model slips into WhatsApp's own formatting: **bold** → *bold*, __x__ → _x_,
 * ~~x~~ → ~x~, headings → a bold line, "- " bullets → "• ", [text](url) → "text (url)". Single
 * asterisks are left alone (already WhatsApp bold), and so is anything inside ``` blocks.
 */
export function whatsAppFormatting(text: string): string {
  return text
    .split(/(```[\s\S]*?```)/)
    .map((part, i) => (i % 2 === 1 ? part : convert(part)))
    .join("");
}

function convert(text: string): string {
  return text
    .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, "*$1*")
    .replace(/__(?=\S)(.+?)(?<=\S)__/g, "_$1_")
    .replace(/~~(?=\S)(.+?)(?<=\S)~~/g, "~$1~")
    .replace(/^#{1,6}\s+(.+?)\s*#*$/gm, (_m, h: string) => `*${h.replace(/^\*(.*)\*$/, "$1")}*`)
    .replace(/^(\s*)[-+]\s+/gm, "$1• ")
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label: string, url: string) =>
      label === url ? url : `${label} (${url})`,
    );
}

/**
 * Reads a numbered answer. Returns the chosen ids, or null if the reply isn't an answer (the
 * agent then treats it as normal text). Never guesses beyond digits, 'all' and 'none'.
 */
export function parseChoiceReply(
  reply: string,
  choices: readonly Choice[],
  multiSelect = false,
): string[] | null {
  const text = reply
    .trim()
    .toLowerCase()
    .replace(/[.!]+$/, "");
  if (multiSelect && text === "all") return choices.map((c) => c.id);
  if (multiSelect && text === "none") return [];
  if (!/^\d+([\s,]+(and\s+)?\d+)*$/.test(text)) return null;
  const picked = [
    ...new Set(
      text
        .split(/[\s,]+|and/)
        .filter(Boolean)
        .map(Number),
    ),
  ];
  if (!multiSelect && picked.length !== 1) return null;
  const ids: string[] = [];
  for (const n of picked) {
    const choice = choices[n - 1];
    if (!choice) return null;
    ids.push(choice.id);
  }
  return ids;
}
