/**
 * Mail alerts (ADR-0034): the rules code applies around the model. Which new mail is urgent enough
 * to wake the family's box for, the Gmail search for new mail, and the typed slots (ADR-0010 §3)
 * an alert may carry: the only parts of an email that reach anyone else, each checked here.
 */

/** Areas an alert is about. A parent sets who handles each but `work` and `other`. */
export const ALERT_AREAS = [
  "bills",
  "school",
  "health",
  "travel",
  "home",
  "work",
  "other",
] as const;
export type AlertArea = (typeof ALERT_AREAS)[number];

/** Currencies an amount may be in. */
export const ALERT_CURRENCIES = [
  "SGD",
  "USD",
  "INR",
  "EUR",
  "GBP",
  "AUD",
  "MYR",
  "HKD",
  "JPY",
  "CNY",
  "AED",
  "IDR",
  "THB",
  "PHP",
  "NZD",
  "CAD",
  "CHF",
] as const;
export type AlertCurrency = (typeof ALERT_CURRENCIES)[number];

/**
 * Subjects (or a sender's name) that likely need someone soon: worth waking a sleeping box for.
 * Everything else waits until the box is awake anyway or the mail is an hour old.
 */
const URGENT =
  /\b(?:bill|billing|payment|pay(?:able)? by|due|overdue|outstanding|invoice|statement|renew(?:al)?|expir(?:es|ing|y)|deadline|action required|action needed|urgent|asap|reminder|final notice|appointment|booking|reservation|flight|boarding|gate change|cancel(?:led|ed|lation)|delay(?:ed)?|reschedul(?:ed|e)|verify|security alert|sign[- ]in attempt|suspicious|consent|permission slip|sign by|rsvp|parcel|delivery|courier)\b/i;

/** Whether new mail is likely urgent (by subject and sender name only). */
export function mailAlertUrgent(mail: { from: string; subject: string }): boolean {
  const name = mail.from.replace(/<[^>]*>/g, " ");
  return URGENT.test(mail.subject) || URGENT.test(name);
}

/**
 * The Gmail search for new mail since `since`: everything but what the person sent, chats, spam,
 * trash, and Gmail's Promotions, Social and Forums tabs.
 */
export function gmailAlertQuery(since: Date): string {
  return `after:${Math.floor(since.getTime() / 1000)} -in:sent -in:chats -in:spam -in:trash -category:promotions -category:social -category:forums`;
}

const LINK =
  /(?:https?:\/\/|www\.|\b[a-z0-9-]+\.(?:com|net|org|io|co|sg|in|uk|ly|me|app|info|biz|xyz)\b)/i;
const EMAIL = /\S@\S/;
const PHONE = /(?:\+?\d[\s().-]*){7,}/;
const MARKUP = /[*_~`<>[\]{}|\\]/;

/**
 * A title that may go to someone else: 3–60 characters on one line, with no links, email
 * addresses, phone numbers or formatting. Null when it isn't one.
 */
export function alertTitle(raw: string): string | null {
  const title = raw.replace(/\s+/g, " ").trim();
  if (title.length < 3 || title.length > 60) return null;
  // oxlint-disable-next-line no-control-regex -- control characters are what is refused
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(raw)) return null;
  if (LINK.test(title) || EMAIL.test(title) || PHONE.test(title) || MARKUP.test(title)) return null;
  return title;
}

/** Whether `day` (YYYY-MM-DD) is a real date from 30 days before `today` to 400 days after. */
export function alertDueOk(day: string, today: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const t = Date.parse(`${day}T00:00:00Z`);
  if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== day) return false;
  const base = Date.parse(`${today}T00:00:00Z`);
  const days = (t - base) / 86_400_000;
  return days >= -30 && days <= 400;
}
