import { getCountry } from "countries-and-timezones";
import { parsePhoneNumberFromString } from "libphonenumber-js/max";

/**
 * Normalises a phone number to E.164 with a region default for numbers typed without a country
 * code (conventions §2: never assume a 10-digit number is US). Null if it isn't a valid number.
 */
export function toE164(input: string, defaultRegion: "SG" | "IN" = "SG"): string | null {
  const parsed = parsePhoneNumberFromString(input, defaultRegion);
  return parsed?.isValid() ? parsed.number : null;
}

/** WhatsApp user JID ("6581234567@s.whatsapp.net") → E.164. Group and LID JIDs return null. */
export function jidToE164(jid: string): string | null {
  const match = /^(\d{6,15})(?::\d+)?@s\.whatsapp\.net$/.exec(jid);
  return match ? toE164(`+${match[1] ?? ""}`) : null;
}

export function e164ToJid(e164: string): string {
  if (!/^\+\d{6,15}$/.test(e164)) throw new TypeError("e164ToJid: not an E.164 number");
  return `${e164.slice(1)}@s.whatsapp.net`;
}

/**
 * The time zone a number's country uses, when it has exactly one (India, Singapore, the UAE, the
 * UK…). Null for countries with several zones (US, Australia…): there the guess would be wrong
 * too often, so Rift asks instead.
 */
export function timeZoneForNumber(e164: string): string | null {
  const country = parsePhoneNumberFromString(e164)?.country;
  const zones = country ? getCountry(country)?.timezones : undefined;
  return zones?.length === 1 ? (zones[0] ?? null) : null;
}
