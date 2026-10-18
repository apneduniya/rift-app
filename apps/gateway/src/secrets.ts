import { detectSecrets, type SecretKind } from "@rift/vault";

/**
 * Pasted secrets (ADR-0017 "Pasted secrets", ADR-0025): a password, code, card or ID number in a
 * chat is replaced by a placeholder before the message is stored, shown to a model or written to
 * memory, so the raw text never reaches Otie's records. In someone's own chat Otie says so, with
 * the Vault link, instead of answering the message; in a group it is scrubbed silently.
 */
export function scrubSecrets(text: string): {
  text: string;
  hidden: boolean;
  kinds: SecretKind[];
} {
  const d = detectSecrets(text);
  return d.hits.length > 0
    ? { text: d.redacted, hidden: true, kinds: [...new Set(d.hits.map((h) => h.kind))] }
    : { text, hidden: false, kinds: [] };
}

/**
 * What Otie says instead of answering. A card number or a one-time code alone gets words about
 * that, not about school logins and changing a password (live run 2: a card got the Vault copy).
 */
export const pastedSecretReply = (
  vaultAddUrl: string,
  kinds: readonly SecretKind[] = [],
): string => {
  if (kinds.length === 1 && kinds[0] === "card")
    return "I don't take card numbers in chat, so I've removed it from what I keep. I can't make payments: please pay on the school's own payment page.\n\nYou may want to delete that message here too.";
  if (kinds.length === 1 && kinds[0] === "code")
    return "I don't take one-time codes in chat, so I've removed it from what I keep. Only type it into the page that asked for it, and never share it with anyone who messages you for it.\n\nYou may want to delete that message here too.";
  return `I don't take passwords or codes in chat, so I've removed it from what I keep. To let Otie use a school login, a parent adds it in the Vault, where the AI never sees it:\n${vaultAddUrl}\n\nYou may want to delete that message here too, and change the password if it's used anywhere else.`;
};
