import { DevOutbox, type EmailSender, ResendSender } from "./sender.js";

export {
  DevOutbox,
  type EmailMessage,
  EmailSendError,
  type EmailSender,
  type OutboxEntry,
  ResendSender,
} from "./sender.js";
export {
  escapeHtml,
  listUnsubscribeHeaders,
  setupReminderEmail,
  signInCodeEmail,
} from "./templates.js";
export { readUnsubscribeToken, unsubscribeToken, unsubscribeUrl } from "./unsubscribe.js";
export {
  classify,
  type DeliveryEvent,
  verifyResendWebhook,
  WebhookSignatureError,
} from "./webhook.js";

/**
 * The sender for an environment: Resend when an API key is set; otherwise the dev outbox, but
 * only outside production (a deployed service without a key gets `null` and must say email is
 * unavailable rather than pretend to send).
 */
export function pickSender(input: {
  resendApiKey: string | undefined;
  from: string;
  production: boolean;
  devOutboxDir?: string | null;
}): EmailSender | null {
  if (input.resendApiKey) return new ResendSender(input.resendApiKey, input.from);
  if (input.production) return null;
  return new DevOutbox(input.devOutboxDir ?? null);
}
