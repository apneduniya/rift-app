import type { ResultBlock, ResultDoc, ResultItem } from "@rift/core";

/**
 * A result document as a WhatsApp message (updates-and-pages §3.9): `*bold*` section titles and `•`
 * bullets, at most `maxLines` lines; actions become numbered choices. Data is escaped so asterisks
 * or underscores in it never turn into formatting. No links: pages are sent only when asked for.
 */
export interface WhatsAppRendering {
  text: string;
  choices: Array<{ id: string; label: string; action: unknown }>;
  truncated: boolean;
}

/** Neutralises WhatsApp formatting characters in data. */
export function escapeWhatsApp(text: string): string {
  return text
    .replace(/([*_~`])/g, "​$1​")
    .replace(/\s+/g, " ")
    .trim();
}

function item(i: ResultItem): string {
  const parts = [i.when ? `${escapeWhatsApp(i.when)} ` : "", escapeWhatsApp(i.title)];
  if (i.who) parts.push(` — ${escapeWhatsApp(i.who)}`);
  if (i.source) parts.push(` (${escapeWhatsApp(i.source.label)})`);
  return `• ${parts.join("")}`;
}

function blockLines(b: ResultBlock): string[] {
  switch (b.type) {
    case "heading":
      return [`*${escapeWhatsApp(b.text)}*`];
    case "text":
      return [escapeWhatsApp(b.text)];
    case "bullets":
      return b.items.map((t) => `• ${escapeWhatsApp(t)}`);
    case "item":
      return [item(b)];
    case "callout":
      return [`${b.tone === "urgent" ? "⚠️ " : ""}${escapeWhatsApp(b.text)}`];
    case "table": {
      const rows = b.rows
        .slice(0, 5)
        .map((r) => `• ${r.map(escapeWhatsApp).filter(Boolean).join(" · ")}`);
      return b.rows.length > 5 ? [...rows, `+${b.rows.length - 5} more`] : rows;
    }
    case "actions":
      return [];
  }
}

export function renderWhatsAppDoc(doc: ResultDoc, maxLines = 14): WhatsAppRendering {
  const lines: string[] = [`*${escapeWhatsApp(doc.title)}*`];
  const choices: WhatsAppRendering["choices"] = [];
  for (const section of doc.sections) {
    const body = section.blocks.flatMap(blockLines);
    if (body.length === 0 && !section.blocks.some((b) => b.type === "actions")) continue;
    if (section.title && body.length > 0) lines.push(`*${escapeWhatsApp(section.title)}*`);
    lines.push(...body);
    for (const b of section.blocks) {
      if (b.type !== "actions") continue;
      for (const a of b.items) {
        if (choices.length < 5)
          choices.push({ id: String(choices.length + 1), label: a.label, action: a.do });
      }
    }
  }
  const truncated = lines.length > maxLines;
  const shown = truncated ? lines.slice(0, maxLines) : lines;
  if (truncated) shown.push("Reply *page* to see all of it.");
  return { text: shown.join("\n"), choices, truncated };
}
