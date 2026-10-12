/** Exactly one emoji as WhatsApp sends it (RGI, so "❤️" with its variation selector, not "❤"). */
export const SINGLE_EMOJI = /^\p{RGI_Emoji}$/v;

export const isSingleEmoji = (text: string): boolean => SINGLE_EMOJI.test(text);

/** How a reaction reads in text: "[reacted 👍]". */
export const reactionText = (emoji: string): string => `[reacted ${emoji}]`;

/**
 * A received reaction's emoji, or null if it isn't exactly one emoji (so a reaction can never carry
 * text into the prompt). A heart sent without its variation selector is accepted as "❤️".
 */
export function receivedEmoji(text: string | null | undefined): string | null {
  if (!text) return null;
  if (isSingleEmoji(text)) return text;
  const withSelector = `${text}\uFE0F`;
  return isSingleEmoji(withSelector) ? withSelector : null;
}
