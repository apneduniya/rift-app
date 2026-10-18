import { detectSecrets } from "@rift/vault";

/**
 * Pasted secrets (ADR-0017 "Pasted secrets", ADR-0025): a password, code, card or ID number in a
 * chat is replaced by a placeholder before the message is stored, shown to a model or written to
 * memory, so the raw text never reaches Otie's records. In someone's own chat Otie says so, with
 * the Vault link, instead of answering the message; in a group it is scrubbed silently.
 */
export function scrubSecrets(text: string): { text: string; hidden: boolean } {
  const d = detectSecrets(text);
  return d.hits.length > 0 ? { text: d.redacted, hidden: true } : { text, hidden: false };
}

export const pastedSecretReply = (vaultAddUrl: string): string =>
  `I don't take passwords or codes in chat, so I've removed it from what I keep. To let Otie use a school login, a parent adds it in the Vault, where the AI never sees it:\n${vaultAddUrl}\n\nYou may want to delete that message here too, and change the password if it's used anywhere else.`;
