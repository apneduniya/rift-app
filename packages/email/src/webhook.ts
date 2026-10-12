import { Resend } from "resend";

/**
 * Resend delivery webhooks (bounces and complaints). The signature (Svix / Standard Webhooks:
 * `svix-id`, `svix-timestamp`, `svix-signature`, signing secret `whsec_…`) is checked by the
 * official SDK, including the timestamp tolerance, before anything is read.
 */
export type DeliveryEvent =
  | { kind: "undeliverable"; reason: "bounce" | "complaint" | "suppressed"; addresses: string[] }
  | { kind: "ignored" };

export class WebhookSignatureError extends Error {}

export function verifyResendWebhook(input: {
  payload: string;
  headers: { id: string | null; timestamp: string | null; signature: string | null };
  secret: string;
  /** Any API key; verification does not call the API. */
  apiKey: string;
}): DeliveryEvent {
  const { id, timestamp, signature } = input.headers;
  if (!id || !timestamp || !signature) throw new WebhookSignatureError("missing signature headers");
  let event: { type: string; data?: unknown };
  try {
    event = new Resend(input.apiKey).webhooks.verify({
      payload: input.payload,
      headers: { id, timestamp, signature },
      webhookSecret: input.secret,
    }) as { type: string; data?: unknown };
  } catch {
    throw new WebhookSignatureError("bad signature");
  }
  return classify(event);
}

/** Which events make an address undeliverable. Transient (soft) bounces do not. */
export function classify(event: { type: string; data?: unknown }): DeliveryEvent {
  const data = (event.data ?? {}) as { to?: unknown; bounce?: { type?: unknown } };
  const addresses = (Array.isArray(data.to) ? data.to : [data.to]).filter(
    (a): a is string => typeof a === "string" && a.includes("@"),
  );
  if (addresses.length === 0) return { kind: "ignored" };
  switch (event.type) {
    case "email.bounced":
      return String(data.bounce?.type ?? "").toLowerCase() === "transient"
        ? { kind: "ignored" }
        : { kind: "undeliverable", reason: "bounce", addresses };
    case "email.complained":
      return { kind: "undeliverable", reason: "complaint", addresses };
    case "email.suppressed":
      return { kind: "undeliverable", reason: "suppressed", addresses };
    default:
      return { kind: "ignored" };
  }
}
