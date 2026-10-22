/**
 * An approval card's stored text (exactly what the chat showed, rendered by the tool's own code
 * from the prepared action, ADR-0010 §4) split into the Approvals page's parts (prototype `.ap`):
 * a title, labelled rows and the exact text. Nothing is dropped: a line that isn't a "Label:
 * value" row goes into the quote, so the page never shows less than the chat did.
 */
export interface CardParts {
  /** What kind of request ("Send mail"). */
  label: string;
  title: string;
  rows: Array<[string, string]>;
  /** The exact text (a mail's body), or null. */
  quote: string | null;
}

const LABEL: Record<string, string> = {
  "email.send": "Send mail",
  "calendar.invite": "Invite people",
  "calendar.delete_own": "Remove from your calendar",
  "calendar.write_own": "Change your calendar",
  "calendar.write_family": "Change the family calendar",
  "booking.create": "Book",
  "whatsapp.send": "Send a message",
  "group.post": "Post in a group",
  "apps.send": "Send a message",
  "apps.write": "Change something in an app",
  "vault.use": "Use a saved login",
};

export const approvalLabel = (capability: string): string => LABEL[capability] ?? "Needs your yes";

/** The Yes button says what it does. */
export const yesLabel = (capability: string): string =>
  capability === "email.send"
    ? "Yes, send"
    : capability === "booking.create"
      ? "Yes, book"
      : capability === "calendar.invite"
        ? "Yes, invite"
        : "Yes";

const ROW = /^([A-Z][A-Za-z]{0,15}): (.+)$/;
/** Leading emoji, symbols and spaces ("✉️ ", "🔁 "). */
const LEAD = /^[^\p{L}\p{N}“"'(]+/u;

export function cardParts(card: string, capability: string): CardParts {
  const lines = card.split("\n");
  const head = (lines[0] ?? "").replace(LEAD, "").trim();
  const rows: Array<[string, string]> = [];
  const rest: string[] = [];
  let inRows = true;
  for (const line of lines.slice(1)) {
    const m = inRows ? ROW.exec(line) : null;
    if (m?.[1] && m[2]) {
      rows.push([m[1], m[2]]);
      continue;
    }
    inRows = false;
    rest.push(line);
  }
  const quote = rest.join("\n").trim() || null;
  const from = /^Send from (.+)$/.exec(head)?.[1];
  if (from) {
    // A mail: its subject is the title, the account it goes from a row.
    const subject = rows.find(([k]) => k === "Subject")?.[1];
    return {
      label: approvalLabel(capability),
      title: subject && subject !== "(none)" ? subject : "An email",
      rows: [["From", from], ...rows],
      quote,
    };
  }
  return {
    label: approvalLabel(capability),
    title: head.replace(/\?$/, "") || "A request",
    rows,
    quote,
  };
}
