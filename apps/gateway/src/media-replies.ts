/**
 * Otie's fixed replies about attachments (ADR-0014 as built): sent by the gateway when it already
 * knows the answer, so no model is called (zero Otie tokens) and the person is never left in
 * silence. Kept together so copy changes stay in one place.
 */
export const MEDIA_REPLIES = {
  tooLong:
    "That voice note is longer than 10 minutes, too long for me in one go. Could you split it into shorter ones?",
  unclear: "Sorry, I couldn't make out that voice note. Could you send it again, or type it?",
  tooBig:
    "That file is too big for me to open. Photos, Word and Excel files can be up to 10 MB, text files up to 1 MB, and PDFs up to 20 MB and 50 pages. Could you send a smaller one?",
  failed: "Sorry, I couldn't open that file. Could you send it again?",
  /** A Word or Excel file the box couldn't read: sending it again won't help (review bot on #116). */
  unreadable:
    "I couldn't open that Word or Excel file. It may be password-protected. Could you send a copy without the password, or a PDF or photo of it?",
  /** Local development only (never in production): the box has no whisper.cpp or model. */
  devNoWhisper:
    "(dev) Voice notes aren't set up on this machine. Run scripts/dev/whisper.sh, set WHISPER_MODEL for the box agents, then restart them.",
} as const;
