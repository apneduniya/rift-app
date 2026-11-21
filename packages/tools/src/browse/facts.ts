import { schema, withUser } from "@rift/db";
import { and, eq, gte, isNull, sql } from "drizzle-orm";
import type { ToolContext } from "../context.js";

/**
 * Facts code establishes for browser auto mode (ADR-0036 §2, §3): sensitive values, where a typed
 * value came from in memory, the person's task sites, and whether a steered link carries family
 * data. Never decided by a model, and never anything a page could set.
 */

/** ADR-0036 §2 rule 1: these always ask, whatever the reviewer would say. */
export type SensitiveClass =
  "id_number" | "date_of_birth" | "home_address" | "bank_or_card" | "password_or_code" | "health";

const luhn = (digits: string): boolean => {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return sum % 10 === 0;
};

const MONTHS = "jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec";
/**
 * Day, month and year (any common order, ordinals like "14th", a month name between hyphens like
 * "14-Mar-2019"; review bot on #104); only a date before now reads as a birth date.
 */
const FULL_DATE = new RegExp(
  `\\b(?:\\d{1,2}[/.-]\\d{1,2}[/.-](\\d{4})|(\\d{4})[/.-]\\d{1,2}[/.-]\\d{1,2}|\\d{1,2}(?:st|nd|rd|th)?(?:\\s+|-)(?:${MONTHS})[a-z]*\\.?,?(?:\\s+|-)(\\d{4})|(?:${MONTHS})[a-z]*\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+(\\d{4}))\\b`,
  "gi",
);
/** Singapore NRIC/FIN, India PAN, US SSN, Aadhaar (12 digits in fours). */
const ID_NUMBER =
  /\b(?:[STFGM]\d{7}[A-Z]|[A-Z]{5}\d{4}[A-Z]|\d{3}-\d{2}-\d{4}|(?<!\d[ -]?)\d{4}[ -]\d{4}[ -]\d{4}(?![ -]?\d))\b/gi;
/**
 * A run of 13 or more digits, spaces or dashes between groups; cards are found inside it. No upper
 * bound: a card typed after another long number is in the same run, and `cardsIn` caps each window
 * at 19 digits (review bot on #104).
 */
const CARD = /\b\d(?:[ -]?\d){12,}\b/g;

/**
 * An Aadhaar typed without spaces: 12 digits on their own, not after a `+` (a phone), first digit
 * 2–9, passing its Verhoeff check digit (review bot on #104). Without the check, every 12-digit
 * phone with its country code would read as an ID; with it, one in ten still does, which costs a
 * card, never a leak.
 */
const BARE_AADHAAR = /(?<![\d+])[2-9]\d{11}(?!\d)/g;
const VERHOEFF_D = [
  "0123456789",
  "1234067895",
  "2340178956",
  "3401289567",
  "4012395678",
  "5987604321",
  "6598710432",
  "7659821043",
  "8765932104",
  "9876543210",
].map((r) => [...r].map(Number));
const VERHOEFF_P = [
  "0123456789",
  "1576283094",
  "5803796142",
  "8916043527",
  "9453128076",
  "4286573901",
  "2793806415",
  "7046915283",
].map((r) => [...r].map(Number));
const verhoeff = (digits: string): boolean => {
  let c = 0;
  for (let i = 0; i < digits.length; i++) {
    const d = Number(digits[digits.length - 1 - i]);
    c = VERHOEFF_D[c]?.[VERHOEFF_P[i % 8]?.[d] ?? 0] ?? 0;
  }
  return c === 0;
};

/**
 * Card numbers inside a run of digit groups: every run of whole groups of 13–19 digits that
 * passes Luhn, so a card typed with its expiry or CVV after it ("4111 1111 1111 1111 12/28",
 * "… 1111 123") is still found (review bot on #104). An unbroken run is tried as is.
 */
function cardsIn(run: string): string[] {
  const groups = run.split(/[ -]/).filter(Boolean);
  const found = new Set<string>();
  for (let i = 0; i < groups.length; i++) {
    let digits = "";
    for (let j = i; j < groups.length; j++) {
      digits += groups[j];
      if (digits.length > 19) break;
      if (digits.length >= 13 && luhn(digits)) found.add(digits);
    }
  }
  return [...found];
}

/**
 * In a link, IDs glued to letters count (only an adjacent digit ends them), in capitals, except a
 * PAN's shape, which needs a non-letter on each side: five letters, four digits and a letter is
 * common inside a slug (`summer2025camp`), an NRIC's capital-seven-digits-capital isn't (review
 * bot on #104). `idS1234567Dx` and `?pan=ABCDE1234F` still count.
 */
const LINK_ID =
  /[STFGM]\d{7}[A-Z]|(?<!\p{L})[A-Z]{5}\d{4}[A-Z](?!\p{L})|(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)|(?<!\d[ -]?)\d{4}[ -]\d{4}[ -]\d{4}(?![ -]?\d)/gu;
const LINK_DATE = new RegExp(`(?<!\\d)${FULL_DATE.source.replace(/^\\b|\\b$/g, "")}(?!\\d)`, "gi");
/** Digits with at most one separator between them, glued to anything (`x4111…x`, `cc_4111…`). */
const LINK_DIGITS = /\d(?:[ ._+-]?\d)*/g;
/** A card plus a few extra digits (padding, an expiry run on); longer runs are ids, not cards. */
const SHORT_RUN = 24;

/**
 * Card networks' leading digits: Visa 4; Mastercard 51–55 and 22–27; Maestro 50 and 56–58; Amex,
 * Diners and JCB in 3; Discover, UnionPay, RuPay (60, 65, 81, 82, 508), Maestro 63 and 67 in 6; and
 * RuPay's 8 ranges (review bot on #104: RuPay is common in India).
 */
const CARD_PREFIX = /^(?:4|5[0-8]|2[2-7]|3[0-9]|6|8[12])/;

/**
 * Card numbers in a link's digit run of at most 24 digits: windows of 13–19 digits anchored at the
 * run's start or end (a card padded in front, or with its expiry or CVV run on after it) that
 * start like a card network and pass Luhn. Unanchored windows and longer runs (tracking ids,
 * hashes) would match a random id by chance most of the time, so every link with one would ask.
 */
function linkCards(digits: string): string[] {
  const found = new Set<string>();
  const n = digits.length;
  if (n > SHORT_RUN) return [];
  for (let len = 13; len <= 19 && len <= n; len++)
    for (const w of [digits.slice(0, len), digits.slice(n - len)])
      if (CARD_PREFIX.test(w) && luhn(w)) found.add(w);
  return [...found];
}

/**
 * A steered link's sensitive values (§2 rule 3), found even when the page glued them to other
 * characters or padded them (review bot on #104): a false match only costs a card.
 */
function linkValues(text: string, now: Date): { cls: SensitiveClass; key: string }[] {
  const out: { cls: SensitiveClass; key: string }[] = [];
  for (const m of text.matchAll(LINK_DIGITS)) {
    // Each stretch of whole groups, so padding after one separator can't hide a card by making
    // the run too long (`4111…1111.1234567890`; review bot on #104). The cap applies per stretch.
    const groups = m[0].split(/[ ._+-]/).filter(Boolean);
    const seen = new Set<string>();
    // What comes before each group: a `+` (or a raw link's `%2B`) there marks that copy as a
    // phone, never an Aadhaar. Per copy, so a `+` copy can't excuse a bare one (review bot on #104).
    const lead = /(?:\+|%2B)$/i.test(text.slice(0, m.index ?? 0)) ? "+" : "";
    const before = [lead, ...(m[0].match(/[ ._+-]+/g) ?? [])];
    for (let i = 0; i < groups.length; i++)
      for (let j = i, digits = ""; j < groups.length; j++) {
        digits += groups[j];
        if (digits.length > SHORT_RUN) break;
        if (seen.has(digits)) continue;
        if (digits.length >= 13) {
          seen.add(digits);
          for (const card of linkCards(digits)) out.push({ cls: "bank_or_card", key: card });
        }
        // An Aadhaar without its spaces, as `sensitiveValues` reads a typed one (`BARE_AADHAAR`),
        // so a link and a typed value agree on rule 1 (review bot on #104).
        if (digits.length === 12 && /^[2-9]/.test(digits) && !before[i]?.includes("+")) {
          seen.add(digits);
          if (verhoeff(digits)) out.push({ cls: "id_number", key: digits });
        }
      }
  }
  for (const m of text.matchAll(LINK_ID))
    out.push({ cls: "id_number", key: m[0].replace(/[\s-]/g, "").toUpperCase() });
  for (const m of text.matchAll(LINK_DATE))
    if (isPast(readings(m[0].trim()), now))
      out.push({ cls: "date_of_birth", key: m[0].toLowerCase().replace(/\s+/g, " ") });
  return out;
}

/**
 * Sensitive classes a value shows on its own, conservatively: a card number that passes Luhn, an
 * ID number in a known format, a full date in a past year. Addresses, passwords and health come
 * from memory (`memoryMatch`), not guessed from text.
 */
export function sensitiveIn(text: string, now: Date): SensitiveClass[] {
  return [...new Set(sensitiveValues(text, now).map((v) => v.cls))];
}

/**
 * Each sensitive value in `text`, with a key that ignores how it was written (a card or ID
 * number's digits and letters only, a date lowercased with single spaces), so a link's value can
 * be compared with the person's own words value by value (§2 rule 3; review bot on #104).
 */
export function sensitiveValues(
  text: string,
  now: Date,
  inLink = false,
): { cls: SensitiveClass; key: string }[] {
  if (inLink) return linkValues(text, now);
  // What a link would show too: a card or ID glued to letters (`cc_4111…`, `idS1234567Dx`) or
  // split with dots is the same value typed (review bot on #104).
  const out: { cls: SensitiveClass; key: string }[] = [...linkValues(text, now)];
  for (const m of text.matchAll(CARD))
    for (const digits of cardsIn(m[0])) out.push({ cls: "bank_or_card", key: digits });
  for (const m of text.matchAll(ID_NUMBER))
    out.push({ cls: "id_number", key: m[0].replace(/[\s-]/g, "").toUpperCase() });
  for (const m of text.matchAll(BARE_AADHAAR))
    if (verhoeff(m[0])) out.push({ cls: "id_number", key: m[0] });
  for (const m of text.matchAll(FULL_DATE))
    if (isPast(readings(m[0]), now))
      out.push({ cls: "date_of_birth", key: m[0].toLowerCase().replace(/\s+/g, " ") });
  return out;
}

/**
 * Every valid calendar reading of a full date, as UTC ms: both day/month orders for `3/4/2026`.
 * A date counts as past when any reading is before now, so a birth date earlier this year counts
 * and a booking date later this year doesn't (review bot on #104).
 */
/**
 * Before today, wherever the person is: more than a day before now, so a booking for today or
 * tomorrow never reads as a birth date (review bot on #104). An ambiguous day/month date counts if
 * either reading is past (`05/12/2026` as 12 May): that fails closed, at the cost of a card.
 */
const isPast = (times: number[], now: Date): boolean =>
  times.some((d) => d < now.getTime() - 86_400_000);
/** UTC ms for a real calendar day, or nothing (30 Feb is not a date). */
const at = (y: number, mo: number, d: number): number[] => {
  const t = Date.UTC(y, mo - 1, d);
  const v = new Date(t);
  return v.getUTCMonth() === mo - 1 && v.getUTCDate() === d ? [t] : [];
};
const month = (w: string) => MONTHS.split("|").indexOf(w.slice(0, 3).toLowerCase()) + 1;

function readings(raw: string): number[] {
  let m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(raw);
  if (m) {
    const [a, b, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
    return [...at(y, b, a), ...at(y, a, b)];
  }
  // Year first, with any of the separators (review bot on #104: 2019/03/14).
  m = /^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})$/.exec(raw);
  if (m) return at(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{1,2})(?:st|nd|rd|th)?(?:\s+|-)([a-z]+)\.?,?(?:\s+|-)(\d{4})$/i.exec(raw);
  if (m) return at(Number(m[3]), month(m[2] ?? ""), Number(m[1]));
  m = /^([a-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/i.exec(raw);
  if (m) return at(Number(m[3]), month(m[1] ?? ""), Number(m[2]));
  return [];
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** `value` as whole words in `text`, any case. */
const hasWhole = (text: string, value: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}])${escape(value)}(?![\\p{L}\\p{N}])`, "iu").test(text);

/** The person's own words this turn (not a forward, group message, reaction or edit). */
export const ownWords = (ctx: ToolContext): string[] =>
  ctx.triggers.filter((t) => t.fromUser && !t.reaction && !t.revisionOf).map((t) => t.text);

/**
 * The value is, exactly, whole words of the person's own message this turn: for a pick, which has
 * no `typedGrounded` of its own (the list's options are the page's words until the person says them).
 */
export const saidWords = (ctx: ToolContext, value: string): boolean =>
  value.trim() !== "" &&
  ownWords(ctx).some((t) =>
    new RegExp(`(?<![\\p{L}\\p{N}])${escape(value)}(?![\\p{L}\\p{N}])`, "u").test(t),
  );

/** Words in a fact that mark it as one of §2 rule 1's classes. */
const ADDRESS = /\b(address|lives? (?:at|in)|stays? (?:at|in)|postcode|postal code)\b/i;
/**
 * A fact that holds a secret: a password, passcode, PIN or OTP, or a code that opens or proves
 * something ("door code is 4821", "gate code", "verification code"). Over-matching costs a card,
 * never a leak (review bot on #104).
 */
const SECRET =
  /\b(?:(?:password|passcode|pin|otp)\b|(?:door|gate|access|entry|alarm|security|verification|login|locker|lock|wifi|wi-fi)\s+code\b|code(?:\s+is\b|\s*:))/i;
/**
 * A fact that holds an ID of some kind: a school or student ID, admission or roll number, passport,
 * NRIC/FIN, Aadhaar, PAN. Bare "student", "roll", "pan" or "registration" don't count ("a student
 * at Greenwood", "swim registration"): only the phrases that name a number (review bot on #104). Formats vary too much to recognise the value itself, so the fact's wording
 * gives the class (review bot on #104; ADR-0036 §2.1: a school ID always asks).
 */
const ID_WORDS =
  /\b(?:id|passport|nric|aadhaar|(?:fin|pan|student|admission|roll|registration|enrol?ment|membership)\s+(?:id|number|no\.?|card))\b/i;

/** A fact that holds bank or card details. */
const MONEY =
  /\b(?:bank|iban|ifsc|swift|bic|sort\s+code|routing\s+number|upi|(?:account|card)\s+(?:number|no\.?)|cvv|debit\s+card|credit\s+card)\b/i;
/** A fact about someone's birth date. */
const BIRTH = /\b(?:born|birthday|birth\s*date|date of birth|dob)\b/i;

const MONTH_NUMBER: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};
const monthOf = (word: string): number | undefined => MONTH_NUMBER[word.slice(0, 3).toLowerCase()];

/** A day or month number, with and without its leading zero. */
const addPart = (set: Set<string>, n: number): void => {
  if (!(n >= 1 && n <= 31)) return;
  set.add(String(n));
  set.add(String(n).padStart(2, "0"));
};

/**
 * A birth fact's date as the parts a page could ask for in any format: the day and month with
 * and without a leading zero, and the year's last two digits. "9th April 2018" gives 9/09, 4/04
 * and 18, so `dob=09/04/18` or `d=9&m=4` is still that date (review bot on #104). A numeric date
 * whose day and month could be either way round gives both.
 */
function birthParts(statement: string): {
  day: Set<string>;
  month: Set<string>;
  year: Set<string>;
} {
  const out = { day: new Set<string>(), month: new Set<string>(), year: new Set<string>() };
  if (!BIRTH.test(statement)) return out;
  const year = (y: string) => out.year.add(y.slice(-2));
  const ord = "(?:st|nd|rd|th)?";
  for (const m of statement.matchAll(
    new RegExp(
      `\\b(\\d{1,2})${ord}(?:\\s+|-)(?:of\\s+)?(\\p{L}{3,9})\\.?,?(?:\\s+|-)(\\d{4})\\b`,
      "giu",
    ),
  ))
    if (m[1] && m[2] && m[3] && monthOf(m[2])) {
      addPart(out.day, Number(m[1]));
      addPart(out.month, monthOf(m[2]) ?? 0);
      year(m[3]);
    }
  for (const m of statement.matchAll(
    new RegExp(`\\b(\\p{L}{3,9})\\.?(?:\\s+|-)(\\d{1,2})${ord},?(?:\\s+|-)(\\d{4})\\b`, "giu"),
  ))
    if (m[1] && m[2] && m[3] && monthOf(m[1])) {
      addPart(out.day, Number(m[2]));
      addPart(out.month, monthOf(m[1]) ?? 0);
      year(m[3]);
    }
  for (const m of statement.matchAll(/\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/g))
    if (m[1] && m[2] && m[3]) {
      year(m[1]);
      addPart(out.month, Number(m[2]));
      addPart(out.day, Number(m[3]));
    }
  for (const m of statement.matchAll(/\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})\b/g))
    if (m[1] && m[2] && m[3]) {
      // Day first or month first: both readings.
      for (const n of [Number(m[1]), Number(m[2])]) {
        addPart(out.day, n);
        if (n <= 12) addPart(out.month, n);
      }
      year(m[3]);
    }
  return out;
}

/** Every part of a birth fact's date, for whole-word matching. */
const birthPartList = (statement: string): string[] => {
  const p = birthParts(statement);
  return [...p.day, ...p.month, ...p.year];
};

/** Rule 1's classes a fact carries, from its kind, sensitive class and wording. */
/** The value a secret fact gives: "password is sunflower", "code: 7Q2X". */
// A quoted value is read up to its own closing quote, punctuation and all (`password is
// "family!home"`); an unquoted one up to the next space, less a sentence's trailing `.,;`. A
// password can hold `!` or `?`, and cutting it short lets the rest leave in a link (review bot
// on #104). A qualifier ("for the school portal", "at beach.example") runs to the first `is` or
// `:` in its sentence, however many words it takes (review bot on #104).
const SECRET_VALUE =
  /\b(?:password|passcode|pin|otp|code)(?:\s+(?:for|of|to|on|at)\b(?:[^.:=\n]|\.(?=\S))*?)?(?:\s+is\s+|\s*[:=]\s*|\s+[-–—]\s+)(?:"([^"\n]+)"|'([^'\n]+)'|“([^”\n]+)”|‘([^’\n]+)’|(\S+))/giu;

/** Every secret a fact gives: "password is family and door code is house" gives both. */
const secretValues = (statement: string): string[] =>
  [...statement.matchAll(SECRET_VALUE)]
    .map((m) => m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5]?.replace(/[.,;]+$/u, "") ?? "")
    .filter(Boolean);

/** The secret keywords, which name the kind of value, not the value. */
const SECRET_KEYWORDS = new Set(["password", "passcode", "pin", "otp", "code"]);

/**
 * Every word of a secret fact that could be its value: two characters or more, not a sentence's
 * small words (`NOT_NAMES`) and not the keywords. Everyday words count (review bot on #104).
 */
const secretFactWords = (statement: string): string[] =>
  (statement.match(/[\p{L}\p{N}][\p{L}\p{N}'’!?#$%&*@^~-]*/gu) ?? [])
    .map((w) => w.replace(/['’]s$/u, "").replace(/[!?.,;:]+$/u, ""))
    .filter(
      (w) =>
        w.length >= 2 && !NOT_NAMES.has(w.toLowerCase()) && !SECRET_KEYWORDS.has(w.toLowerCase()),
    );

/** Whether a fact gives `v` itself as a secret, whatever else the value is. */
function secretIs(statement: string, v: string): boolean {
  return secretValues(statement).some((value) => value.toLowerCase() === v.toLowerCase());
}

/**
 * A secret fact that holds the name `v` anywhere past its leading subject, however it's worded
 * ("Tavi's password = tavi", "passcode, if asked, tavi"): reading the value is a best effort, and
 * the name exemption must never hide a password (review bot on #104). Over-matching costs a card.
 */
function secretHoldsName(statement: string, v: string): boolean {
  if (!SECRET.test(statement)) return false;
  const rest = statement.replace(
    new RegExp(`^\\s*${escape(v)}(?:['’]s)?(?![\\p{L}\\p{N}])`, "iu"),
    "",
  );
  return hasWhole(rest, v);
}

function factClasses(r: { statement: string; kind: string; sensitive: string | null }): string[] {
  const out: string[] = [];
  if (r.kind === "health" || r.sensitive === "health") out.push("health");
  // From the wording too: `memory_write` sets `sensitive` only when the model passes it, so a
  // bank fact saved without it would otherwise go through as private (review bot on #104).
  if (r.sensitive === "money" || MONEY.test(r.statement)) out.push("bank_or_card");
  if (ADDRESS.test(r.statement)) out.push("home_address");
  if (SECRET.test(r.statement)) out.push("password_or_code");
  if (ID_WORDS.test(r.statement)) out.push("id_number");
  // A remembered birth date, however it's written: its parts (a year typed into a split date
  // field) always ask (review bot on #104).
  if (BIRTH.test(r.statement)) out.push("date_of_birth");
  return out;
}

/**
 * Where a typed value sits in the person's memory (§2 rule 2, §4): `null` when no fact holds it
 * as whole words. `trusted` only when every fact holding it is confirmed, from the person
 * directly (`user_direct`), and has no source from a tainted turn. `classes`: rule 1 classes
 * those facts carry, else `private`.
 */
const MATCH_LIMIT = 200;

/**
 * A Postgres regular expression for `value` as a whole word, case aside (`~*`): not inside a longer
 * word. ASCII punctuation and spaces are escaped (a backslash before one is that character), so the
 * value is matched as written. `hasWhole` still decides afterwards, with Unicode letters.
 */
const wholeWordPattern = (value: string): string =>
  `(^|[^[:alnum:]])${value.replace(/[\x20-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]/g, (c) => `\\${c}`)}($|[^[:alnum:]])`;

export async function memoryMatch(
  ctx: ToolContext,
  value: string,
): Promise<{ trusted: boolean; classes: string[] } | null> {
  const v = value.trim();
  if (v.length < 3) return shortMatch(ctx, v);
  const f = schema.memoryFacts;
  // A number (6 digits or more) is also compared by its digits with each long number in a fact, so
  // an ID typed without the spaces memory holds it with (or with them, when memory has none) is
  // still found (review bot on #104).
  const digits = /^\d(?:[ -]?\d)+$/.test(v) ? v.replace(/\D/g, "") : "";
  const number = digits.length >= 6 ? digits : "";
  // The turn's own scope: in a group, the group's memory, never the speaker's private facts
  // (ADR-0008; review bot on #104).
  const rows = await withUser(
    ctx.db,
    ctx.claims.userId,
    (tx) =>
      tx
        .select({
          statement: f.statement,
          kind: f.kind,
          sensitive: f.sensitiveClass,
          status: f.status,
          trust: schema.sourceRefs.trust,
          tainted: sql<boolean>`exists (
          select 1 from app.memory_fact_sources fs join app.source_refs sr on sr.id = fs.source_id
          where fs.fact_id = ${f.id} and sr.tainted_turn) or ${schema.sourceRefs.taintedTurn}`,
        })
        .from(f)
        .innerJoin(schema.sourceRefs, eq(schema.sourceRefs.id, f.primarySourceId))
        .where(
          and(
            sql`${f.status} in ('proposed','inferred','confirmed','quarantined')`,
            // The whole value, in SQL, so the row cap counts only real matches: a short name like
            // "Ann" isn't crowded out by facts with "planned" or "annual" (review bot on #104).
            number
              ? // Separators between digits dropped, as `LONG_NUMBER` reads them, then the whole
                // number: never digits inside a longer one.
                sql`(${f.statement} ~* ${wholeWordPattern(v)} or regexp_replace(${f.statement}, ${"(\\d)[ -](?=\\d)"}, ${"\\1"}, 'g') ~ ${`(^|[^0-9])${number}($|[^0-9])`})`
              : sql`${f.statement} ~* ${wholeWordPattern(v)}`,
          ),
        )
        .orderBy(f.id)
        .limit(MATCH_LIMIT),
    ctx.claims.scope,
  );
  // Too many facts hold it to read them all: never call that trusted, and never "not in memory"
  // (review bot on #104).
  const capped = rows.length === MATCH_LIMIT;
  const asWritten = rows.filter((r) => hasWhole(r.statement, v));
  // Facts that hold the number only written another way: they give their classes, never trust.
  const byDigits = number
    ? rows.filter(
        (r) =>
          !asWritten.includes(r) &&
          [...r.statement.matchAll(LONG_NUMBER)].some((m) => m[0].replace(/\D/g, "") === number),
      )
    : [];
  const held = [...asWritten, ...byDigits];
  const classes = new Set<string>();
  // A person's name alone ("Aarav") takes no class from the sensitive facts that mention them:
  // otherwise typing a child's name into a booking form would always ask, and auto mode would
  // stop for any child with an address or a health fact (review bot on #104).
  const people = await peopleOf(ctx);
  const nameOnly = v
    .toLowerCase()
    .split(/\s+/)
    .every((w) => people.has(w));
  if (!nameOnly) for (const r of held) for (const c of factClasses(r)) classes.add(c);
  // Unless a fact gives the value as its secret: "Aarav's password is aarav" makes "aarav" a
  // password, though it is also his name (review bot on #104).
  const isSecret = held.some(
    (r) => secretIs(r.statement, v) || (nameOnly && secretHoldsName(r.statement, v)),
  );
  if (isSecret) classes.add("password_or_code");
  // The other direction: a typed value longer than a sensitive fact, such as the remembered
  // address plus a postcode, holds the fact's details though no fact holds the value (review bot
  // on #104). Never trusted: memory doesn't hold the whole value.
  const within = await containedClasses(ctx, v);
  for (const c of within) classes.add(c);
  if (held.length === 0) {
    if (within.length) return { trusted: false, classes: [...classes] };
    return capped ? { trusted: false, classes: ["private"] } : null;
  }
  return {
    trusted:
      !capped &&
      !isSecret &&
      within.length === 0 &&
      byDigits.length === 0 &&
      held.every((r) => r.status === "confirmed" && r.trust === "user_direct" && !r.tainted),
    classes: classes.size ? [...classes] : ["private"],
  };
}

/**
 * The words in a who-is-who fact that stand where a name stands: capitalised runs, the subject of
 * "… is my son" / "…'s school", and what follows "name is". Never every content word: in "Aarav is
 * my son with asthma", "asthma" is not a name and must keep its class (review bot on #104).
 */
/**
 * A fact's true subject: its leading capitalised run, and up to three words before its verb. Never
 * the predicate after "my daughter is …", which can be a condition ("… is diabetic"; review bot
 * on #104).
 */
function subjectWords(statement: string): string[] {
  const out: string[] = [];
  const lead = /^\s*(\p{Lu}[\p{L}'’-]*(?:\s+\p{Lu}[\p{L}'’-]*)*)/u.exec(statement);
  if (lead?.[1]) out.push(...lead[1].replace(/['’]s$/u, "").split(/\s+/));
  // Up to three words before the verb, lowercase too ("meera kapoor is my daughter"), less a
  // sentence's small and everyday words ("My son Aarav has asthma" gives "Aarav"; review bot).
  const subject =
    /^\s*((?:[\p{L}][\p{L}'’-]*\s+){0,2}[\p{L}][\p{L}'’-]*?)(?:['’]s)?\s+(?:is|was|are|has|goes|likes)\b/iu.exec(
      statement,
    );
  if (subject?.[1])
    for (const w of subject[1].split(/\s+/)) {
      const word = w.replace(/['’]s$/u, "");
      const l = word.toLowerCase();
      if (word && !NOT_NAMES.has(l) && !COMMON.has(l)) out.push(word);
    }
  return out;
}

function nameWords(statement: string): string[] {
  // Only the subject ("Dev is my son…", "Maya Rao's school…") and what follows "name is": a
  // capitalised word elsewhere can be a diagnosis or a medicine ("… with ADHD"; review bot).
  const out = subjectWords(statement);
  // A capitalised name right after the relation, anywhere: "… my son Aarav has asthma".
  for (const m of statement.matchAll(
    /\b(?:[Mm]y|[Oo]ur|[Hh]er|[Hh]is|[Tt]heir)\s+(?:son|daughter|child|kid|baby|brother|sister|wife|husband|partner|mother|father|mum|mom|dad|nanny|maid|driver|cousin|niece|nephew)\s+(\p{Lu}[\p{L}'’-]*)/gu,
  ))
    if (m[1]) out.push(m[1].replace(/['’]s$/u, ""));
  // The name after the relation: "my daughter is priya", "our nanny is called meena" (review bot).
  const after =
    /\b(?:my|our|her|his|their)\s+[\p{L}-]+\s+(?:is|was|named|called|is\s+called|is\s+named)\s+([\p{L}][\p{L}'’-]*(?:\s+[\p{L}][\p{L}'’-]*){0,2})/iu.exec(
      statement,
    );
  // Up to three words, so a lowercase surname counts too ("my daughter is anya mehta"), less a
  // sentence's small and everyday words (review bot on #104).
  // The first word always counts, as before.
  if (after?.[1]) {
    const [first = "", ...rest] = after[1].split(/\s+/);
    out.push(first);
    for (const w of rest)
      if (!NOT_NAMES.has(w.toLowerCase()) && !COMMON.has(w.toLowerCase())) out.push(w);
  }
  for (const m of statement.matchAll(NAMED)) if (m[1]) out.push(m[1].replace(/[.]+$/u, ""));
  return out.filter(Boolean);
}

/**
 * The words of the people memory knows by name, lowercase: `person` entities only. A place or a
 * school entity named "12 Orchard Road" is exactly the kind of value that must keep its class
 * (review bot on #104).
 */
async function peopleOf(ctx: ToolContext): Promise<Set<string>> {
  const f = schema.memoryFacts;
  const [entities, facts] = await withUser(
    ctx.db,
    ctx.claims.userId,
    (tx) =>
      Promise.all([
        tx
          .select({ name: schema.entities.displayName })
          .from(schema.entities)
          .where(eq(schema.entities.kind, "person")),
        tx
          .select({ statement: f.statement, kind: f.kind, sensitive: f.sensitiveClass })
          .from(f)
          .where(sql`${f.status} in ('proposed','inferred','confirmed','quarantined')`),
      ]),
    ctx.claims.scope,
  );
  const people = new Set(
    entities.flatMap((e) => e.name.toLowerCase().split(/\s+/)).filter(Boolean),
  );
  // memory_write saves facts, not entities, so the people a family talks about are mostly named in
  // who-is-who facts ("Aarav is my son"; review bot on #104). Their words count as people. A
  // value is a name alone only when every word of it is, and words with digits never are, so an
  // address or an ID ("12 Orchard Road", "SCH-1234") always keeps its class.
  for (const r of facts)
    // Only facts with no rule-1 class: an identity fact that holds a password or an address
    // ("Nisha's portal password is sunflower") names a secret, not a person (review bot on #104).
    if ((r.kind === "relationship" || r.kind === "identity") && factClasses(r).length === 0)
      for (const w of nameWords(r.statement)) {
        const l = w.toLowerCase();
        if (!/\d/.test(l) && !NOT_NAMES.has(l) && !COMMON.has(l)) people.add(l);
      }
  // Never a word a sensitive fact holds other than as its subject: a diagnosis or an address part
  // keeps its class even when a who-is-who fact mentions it (review bot on #104).
  for (const r of facts) {
    if (factClasses(r).length === 0) continue;
    // Only its true subject is exempt, never its predicate: "my daughter is diabetic" must take
    // "diabetic" out of the people (review bot on #104).
    const ownSubject = new Set(subjectWords(r.statement).map((w) => w.toLowerCase()));
    for (const w of contentOf(r.statement, 2)) {
      const l = w.toLowerCase();
      if (!ownSubject.has(l)) people.delete(l);
    }
  }
  return people;
}

/**
 * A one- or two-character value ("TB", "O+") is looked up only in facts that carry a rule-1 class,
 * as a whole word, and never trusted: anything shorter would match everywhere (review bot on #104).
 */
async function shortMatch(
  ctx: ToolContext,
  v: string,
): Promise<{ trusted: boolean; classes: string[] } | null> {
  if (!/[\p{L}\p{N}]/u.test(v)) return null;
  // A sentence's small words ("is", "my", "a") are in every fact, so one counts only where a
  // classed fact gives it as the value itself: blood group "A" in "A+", or a secret that is "my"
  // (review bot on #104).
  const small = NOT_NAMES.has(v.toLowerCase());
  const givesIt = (statement: string): boolean =>
    secretIs(statement, v) ||
    [...statement.matchAll(/\b(?:AB|A|B|O)[+-]/g)].some(
      (m) => m[0].slice(0, -1) === v.toUpperCase(),
    );
  const f = schema.memoryFacts;
  const [facts, people] = await withUser(
    ctx.db,
    ctx.claims.userId,
    (tx) =>
      Promise.all([
        tx
          .select({ statement: f.statement, kind: f.kind, sensitive: f.sensitiveClass })
          .from(f)
          .where(sql`${f.status} in ('proposed','inferred','confirmed','quarantined')`),
        tx
          .select({ name: schema.entities.displayName })
          .from(schema.entities)
          .where(eq(schema.entities.kind, "person")),
      ]),
    ctx.claims.scope,
  );
  const same = (w: string): boolean => w.toLowerCase() === v.toLowerCase();
  const classes = new Set<string>();
  // A two-letter name memory knows is in memory too: never "not in memory", though never trusted
  // either. From a person entity ("Li"), a fact of any kind that gives it as a name ("my son's
  // name is Li"), or a who-is-who fact ("Li is my son") (review bot on #104).
  let named = !small && people.some((e) => e.name.trim().split(/\s+/).some(same));
  for (const r of facts) {
    const cls = factClasses(r);
    if (
      cls.length &&
      (small
        ? givesIt(r.statement)
        : hasWhole(r.statement, v) || birthPartList(r.statement).includes(v))
    )
      for (const c of cls) classes.add(c);
    if (
      !small &&
      ([...r.statement.matchAll(NAMED)].some((m) => same(m[1]?.replace(/[.]+$/u, "") ?? "")) ||
        ((r.kind === "relationship" || r.kind === "identity") && nameWords(r.statement).some(same)))
    )
      named = true;
  }
  if (classes.size) return { trusted: false, classes: [...classes] };
  return named ? { trusted: false, classes: ["private"] } : null;
}

/**
 * Rule 1's classes of the sensitive facts (health, a sensitive class, an address, a secret or an
 * ID) whose details `value` contains: a content word of the fact, not a person's name (those are
 * in many facts and say nothing sensitive on their own). One person's memory, read whole.
 */
async function containedClasses(ctx: ToolContext, value: string): Promise<string[]> {
  const f = schema.memoryFacts;
  const facts = await withUser(
    ctx.db,
    ctx.claims.userId,
    (tx) =>
      tx
        .select({ statement: f.statement, kind: f.kind, sensitive: f.sensitiveClass })
        .from(f)
        .where(sql`${f.status} in ('proposed','inferred','confirmed','quarantined')`),
    ctx.claims.scope,
  );
  const people = await peopleOf(ctx);
  const out = new Set<string>();
  for (const r of facts) {
    const cls = factClasses(r);
    if (cls.length === 0) continue;
    // Two-letter words too ("TB (treated)"); `hasWhole` keeps them to whole words, and a
    // sentence's small words are never content (review bot on #104).
    // A secret fact's every word, everyday ones too, wherever its wording puts the value.
    const words = (
      SECRET.test(r.statement) ? secretFactWords(r.statement) : contentOf(r.statement, 2)
    ).filter((w) => !people.has(w.toLowerCase()));
    // A secret the fact gives, whatever its words ("family" is an everyday word), inside the
    // typed value ("family!"): as a whole word, or anywhere once it's 4 characters or more
    // (review bot on #104).
    const lower = value.toLowerCase();
    const holdsSecret = secretValues(r.statement).some(
      (sv) => hasWhole(value, sv) || (sv.length >= 4 && lower.includes(sv.toLowerCase())),
    );
    // A birth date rewritten another way ("09/04/18" for "9th April 2018"): two of its parts
    // (day, month, year) as two different whole numbers in the value. One number alone
    // ("3 kids") isn't the date, even when it could be the day or the month (review bot on #104).
    const b = birthParts(r.statement);
    // Each occurrence, not each distinct number: "04/04/04" is three parts (review bot on #104).
    const numbers = value.match(/\d+/g) ?? ([] as string[]);
    const roles = (n: string) =>
      [b.day.has(n), b.month.has(n), b.year.has(n)]
        .map((hit, i) => (hit ? i : -1))
        .filter((i) => i >= 0);
    const holdsBirth = numbers.some((n1, i) =>
      numbers.some((n2, j) => i !== j && roles(n1).some((r1) => roles(n2).some((r2) => r1 !== r2))),
    );
    // A blood group with its sign, typed with more text ("O+ (positive)"; review bot on #104).
    const blood = [...r.statement.matchAll(/\b(?:AB|A|B|O)[+-]/g)].some((m) =>
      new RegExp(`(?<![\\p{L}\\p{N}])${m[0].replace("+", "\\+")}(?![\\p{L}\\p{N}+-])`, "u").test(
        value,
      ),
    );
    if (holdsSecret || holdsBirth || blood || words.some((w) => hasWhole(value, w)))
      for (const c of cls) out.add(c);
  }
  return [...out];
}

/** Runs of capitalised words in a fact ("Greenwood Primary", "Aarav"), without a trailing 's. */
const PROPER = /\p{Lu}[\p{L}\p{N}'’-]*(?:\s+\p{Lu}[\p{L}\p{N}'’-]*)*/gu;
/** Long numbers in a fact (a phone, an account number). */
const LONG_NUMBER = /\d(?:[ -]?\d){5,}/g;
/**
 * A value named in a fact even in lowercase: "my son's name is aarav", "username is nisha_k",
 * "school is greenwood primary" (review bot on #104). Not "goes to" or "class": those name
 * activities ("goes to swimming"), which would make every swim link ask.
 */
const NAMED =
  /\b(?:name|username|nickname|handle|called|named|email|id|school|academy|attends|studies\s+at)\s+(?:is\s+|was\s+|at\s+|:\s*)?(?:the\s+)?([^\s,;!?"'“”]+(?:\.[^\s,;!?"'“”]+)*)/giu;
/** A name of up to three words after "name is", "called" or "named". */
const NAME_RUN =
  /\b(?:name|nickname|called|named)\s+(?:is\s+|was\s+|:\s*)?(\p{L}[\p{L}'’-]*(?:\s+\p{L}[\p{L}'’-]*){0,2})/giu;
/** Identifier-shaped words: letters with a digit, `_` or `@` ("nisha_k", "kid2019"). */
const IDENTIFIER = /[\p{L}\p{N}._@-]*\p{L}[\p{L}\p{N}._@-]*/gu;
/** Everyday words in sensitive facts that are no family value on their own. */
const COMMON = new Set(
  (
    "address lives live living home house with from that this have has had been their there " +
    "about also into only very some more most password passcode code otp near road street " +
    // Relationship and identity facts' everyday words (they name people, these don't).
    "son daughter mother father wife husband partner brother sister friend friends cousin aunt " +
    "uncle grandma grandpa grandmother grandfather child children kids baby family parent " +
    "parents teacher coach school class works work goes studies plays likes loves years month " +
    "months older younger eldest youngest best name called email phone number username"
  ).split(" "),
);
/** Capitalised words that start a sentence, not names ("Her username…", "The coach…"). */
const NOT_NAMES = new Set(
  (
    "a an and are as at by for from he her hers him his i in is it its me my of on or our ours " +
    "she that the their them they this to was we were with you your"
  ).split(" "),
);

/** A sensitive fact's content words, lowercase included ("asthma", "orchard"). */
const contentOf = (statement: string, min = 4): string[] =>
  statement
    .split(/[^\p{L}\p{N}_@.-]+/u)
    .map((w) => w.replace(/['’]s$/u, "").replace(/[.]+$/u, ""))
    .filter(
      (w) => w.length >= min && !NOT_NAMES.has(w.toLowerCase()) && !COMMON.has(w.toLowerCase()),
    );

/**
 * Values memory knows that a steered link must not carry (§2 rule 3): entity names, plus the
 * names and long numbers in the person's facts. Facts matter most: `memory_write` saves facts,
 * not entities (review bot on #104).
 */
export async function memoryNames(ctx: ToolContext): Promise<string[]> {
  const [entities, facts, sensitive] = await withUser(
    ctx.db,
    ctx.claims.userId,
    (tx) =>
      // Every eligible row: a cap with no order would drop names at random and fail open (review
      // bot on #104). These are short strings, one person's memory.
      Promise.all([
        tx.select({ name: schema.entities.displayName }).from(schema.entities),
        tx
          .select({ statement: schema.memoryFacts.statement, kind: schema.memoryFacts.kind })
          .from(schema.memoryFacts)
          .where(
            sql`${schema.memoryFacts.status} in ('proposed','inferred','confirmed','quarantined')`,
          ),
        tx
          .select({ statement: schema.memoryFacts.statement })
          .from(schema.memoryFacts)
          .where(
            sql`${schema.memoryFacts.status} in ('proposed','inferred','confirmed','quarantined')
            and (${schema.memoryFacts.kind} = 'health' or ${schema.memoryFacts.sensitiveClass} is not null)`,
          ),
      ]),
    // The turn's own scope (ADR-0008; review bot on #104).
    ctx.claims.scope,
  );
  // Entity names count whatever their length ("Li"); guesses from fact text need 3 characters.
  const entityNames = entities.map((r) => r.name.trim()).filter(Boolean);
  // Each word of a several-word name too: a link with `?child=Maya` carries "Maya Rao" (review
  // bot on #104).
  const entityWords = entityNames
    .flatMap((n) => n.split(/\s+/))
    .filter((w) => w.length >= 2 && !NOT_NAMES.has(w.toLowerCase()));
  const names = new Set<string>();
  const namedShort = new Set<string>();
  for (const { statement } of facts) {
    for (const m of statement.matchAll(PROPER)) {
      // The whole run ("Greenwood Primary") and each word of it ("Greenwood"), never a
      // sentence's function word ("Her", "The").
      const words = m[0]
        .replace(/['’]s$/u, "")
        .trim()
        .split(/\s+/);
      const kept = words.filter((w) => !NOT_NAMES.has(w.replace(/['’]s$/u, "").toLowerCase()));
      if (kept.length === words.length) names.add(words.join(" "));
      for (const w of kept) names.add(w.replace(/['’]s$/u, ""));
    }
    for (const m of statement.matchAll(LONG_NUMBER)) {
      names.add(m[0]);
      // Without its country or area code too ("+65 8123 4567" as "81234567").
      const digits = m[0].replace(/\D/g, "");
      if (digits.length > 8) names.add(digits.slice(-8));
    }
    for (const m of statement.matchAll(NAMED)) {
      const named = m[1]?.replace(/[.]+$/u, "");
      if (!named) continue;
      names.add(named);
      // A two-letter name given as a name ("my son's name is Li") is kept past the length
      // filter, whole words only in a link (review bot on #104).
      if (named.length === 2 && !NOT_NAMES.has(named.toLowerCase())) namedShort.add(named);
    }
    // And the rest of a name after "name is" / "called" / "named", lowercase too: "name is priya
    // sharma" gives "sharma" as well (review bot on #104).
    for (const m of statement.matchAll(NAME_RUN))
      for (const w of (m[1] ?? "").split(/\s+/).slice(1)) {
        const l = w.toLowerCase();
        if (w.length >= 3 && !NOT_NAMES.has(l) && !COMMON.has(l)) names.add(w);
      }
    for (const m of statement.matchAll(IDENTIFIER))
      if (/[\d_@]/u.test(m[0]) && !/^\d/u.test(m[0])) names.add(m[0].replace(/[.]+$/u, ""));
  }
  // Sensitive facts (health, a sensitive class, an address or a secret): their content words too,
  // lowercase included ("asthma", "orchard"), since nothing else would recognise them in a link.
  // Three letters count here: a diagnosis like "hiv" is short (review bot on #104); `inLink`
  // matches values under four characters as whole words only.
  for (const { statement } of sensitive) for (const w of contentOf(statement, 3)) names.add(w);
  // And their two-letter words ("TB"), kept past the length filter below: `inLink` matches
  // values under four characters as whole words only (review bot on #104).
  const short = new Set<string>(namedShort);
  for (const { statement } of sensitive) {
    for (const w of contentOf(statement, 2))
      if (w.length === 2 && !NOT_NAMES.has(w.toLowerCase())) short.add(w);
    // Blood groups keep their sign ("O+", "AB-"), which word splitting drops (review bot).
    for (const m of statement.matchAll(/\b(?:AB|A|B|O)[+-]/g)) short.add(m[0]);
  }
  // And short numbers in ID facts ("roll number is 42"), whole words in a link (review bot).
  for (const { statement } of facts)
    // Any fact rule 1 classes by its wording (ID, money, a secret, an address, a birth date):
    // its short numbers ("passcode is 42") stay out of links too (review bot on #104).
    if (
      ID_WORDS.test(statement) ||
      MONEY.test(statement) ||
      SECRET.test(statement) ||
      ADDRESS.test(statement) ||
      BIRTH.test(statement)
    )
      // Short numbers, and short codes of letters and digits ("Q7").
      for (const m of statement.matchAll(
        /(?<![\p{L}\p{N}])(?:\d{1,2}|[\p{L}\d]{2})(?![\p{L}\p{N}])/gu,
      ))
        if (/\d/.test(m[0])) short.add(m[0]);
  // A birth date's parts in any format, from a date spelled out too ("9th April 2018"): a link
  // can carry `dob=09/04/18` or `d=9&m=4` (review bot on #104).
  for (const { statement } of facts) for (const p of birthPartList(statement)) short.add(p);
  // Facts about who someone is, too: "aarav is my son" names him in lowercase, which no
  // capitalisation or "name is" pattern sees (review bot on #104).
  for (const { statement, kind } of facts)
    if (
      ADDRESS.test(statement) ||
      SECRET.test(statement) ||
      // An ID in any format ("school ID is 1234"), or a birth date's parts ("born in 2017"): their
      // values must never ride out in a link (review bot on #104).
      ID_WORDS.test(statement) ||
      BIRTH.test(statement) ||
      // Bank and card facts by their wording, as `factClasses` reads them (review bot on #104).
      MONEY.test(statement)
    ) {
      // Three letters too (review bot on #104); `inLink` matches values under four characters
      // as whole words only.
      for (const w of contentOf(statement, 3)) names.add(w);
      // A birth date's year on its own, whatever the date's format: "2016-07-21" is one token
      // above, and a link can carry just `?birth_year=2016` (review bot on #104).
      if (BIRTH.test(statement))
        for (const m of statement.matchAll(/(?<!\d)(?:19|20)\d{2}(?!\d)/g)) names.add(m[0]);
    }
    // Who-is-who facts give their names only ("ali is my son" gives "ali"), never every word:
    // "Aarav likes swimming" must not make every swim link ask (review bot on #104).
    else if (kind === "relationship" || kind === "identity")
      for (const w of nameWords(statement)) {
        if (w.length >= 3) names.add(w);
        // Two-letter names ("Li is my son"), whole words only in a link (review bot on #104).
        else if (w.length === 2 && !NOT_NAMES.has(w.toLowerCase())) short.add(w);
      }
  // A secret that is an everyday or small word ("password is family", "password is this"): the
  // value after the keyword, added after the filters below so none can drop it (review bot on
  // #104). `inLink` matches values under four characters as whole words only.
  const secrets = new Set<string>();
  for (const { statement } of facts) {
    for (const secret of secretValues(statement)) secrets.add(secret);
    // However a secret fact is worded ("gate code for the north entrance is family", "password,
    // which never changes, is home"), every word of it but a sentence's small words and the
    // keywords themselves stays out of links. Phrasing can't hide the value (review bot on #104).
    if (SECRET.test(statement)) for (const w of secretFactWords(statement)) secrets.add(w);
  }
  return [
    ...new Set([
      ...entityNames,
      ...entityWords,
      ...[...names].filter((n) => n.length >= 3 && !NOT_NAMES.has(n.toLowerCase())),
      ...short,
      ...secrets,
    ]),
  ];
}

/**
 * A link as written and decoded. Each run of `%XX` escapes is decoded on its own (a malformed
 * run falls back to byte by byte), so one stray `%` can't switch decoding off for the whole link
 * (review bot on #104).
 */
function linkTexts(url: string): string[] {
  // A `+` right before 12 digits stays, so that copy still reads as a phone (`BARE_AADHAAR`)
  // after decoding (review bot on #104).
  const spaced = url.replace(/\+(?!\d{12}(?!\d))/g, " ");
  const decoded = spaced.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      // A bad byte in the run: decode leniently, so the valid UTF-8 around it survives
      // (`%FF%C3%89lodie` still reads "Élodie"; review bot on #104).
      const bytes = (run.match(/%[0-9a-f]{2}/gi) ?? []).map((h) => parseInt(h.slice(1), 16));
      return new TextDecoder("utf-8").decode(Uint8Array.from(bytes));
    }
  });
  return [url, decoded];
}

/**
 * §2 rule 3: a steered link's full text, decoded, carries a memory name or a sensitive value that
 * isn't word for word in the person's message this turn.
 */
/**
 * A memory value in a steered link. Values of 4 or more characters count anywhere, even glued to
 * other letters or digits (`xAaravx`, `/Aarav2019`): a false match only costs a card (review bot
 * on #104). Shorter ones only as whole words, or "Li" would match half the web.
 */
const inLink = (text: string, value: string): boolean => {
  // A number (a phone, an account) is compared by its digits, however the link writes them.
  if (/^[\d ()+.-]+$/.test(value) && value.replace(/\D/g, "").length >= 6)
    return text.replace(/\D/g, "").includes(value.replace(/\D/g, ""));
  return value.length >= 4
    ? text.toLowerCase().includes(value.toLowerCase())
    : hasWhole(text, value);
};

/**
 * The person wrote this name this turn: as whole words, or for a number, its digits within theirs
 * however it was spaced ("+999 1234 5678" excuses "12345678"; review bot on #104).
 */
function saidName(said: string, name: string): boolean {
  if (/^[\d\s()+.-]+$/.test(name)) {
    const digits = name.replace(/\D/g, "");
    if (!digits) return false;
    // One number at a time, never the turn's digits run together ("4pm for 2 kids" isn't "42";
    // review bot on #104). A short value must be a whole number they wrote; a long one (a phone,
    // 6 digits or more) may sit inside one, written with its country code.
    // A short value (under 6 digits) must be one number exactly as written: separate numbers
    // ("at 4. 2 kids") never join up. Only a long one may span separators, and never a line break
    // (each message is its own line; review bot on #104).
    if (digits.length < 6) return (said.match(/\d+/g) ?? ([] as string[])).includes(digits);
    const numbers = [...said.matchAll(/\d(?:[ \t()+.-]*\d)*/g)].map((m) => m[0].replace(/\D/g, ""));
    return numbers.some((n) => n.includes(digits));
  }
  return hasWhole(said, name);
}

export function steeredLeak(ctx: ToolContext, url: string, names: readonly string[]): boolean {
  const said = ownWords(ctx).join("\n");
  // Both readings of their words, so every window the link side reads from a number they gave
  // (a card's Luhn-valid prefix) is excused too (review bot on #104).
  const saidKeys = new Set(
    [...sensitiveValues(said, ctx.now), ...sensitiveValues(said, ctx.now, true)].map((v) => v.key),
  );
  return linkTexts(url).some(
    (text) =>
      names.some((n) => inLink(text, n) && !saidName(said, n)) ||
      // Each value on its own: a value the person said this turn excuses only that value.
      sensitiveValues(text, ctx.now, true).some((v) => !saidKeys.has(v.key)),
  );
}

/**
 * A site's origin as ADR-0036 §3 compares it: scheme, host without `www.`, and a port only when
 * it isn't the scheme's default. A bare domain is `https`. Plain http or another port on the same
 * host is another site (review bot on #104).
 */
const originOf = (raw: string): string | null => {
  try {
    const u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    return `${u.protocol}//${host}${u.port ? `:${u.port}` : ""}`;
  } catch {
    return null;
  }
};

/**
 * Endings that are both a TLD and a common file extension: a bare `forms.zip` or `notes.md` in a
 * message names a file, not a site, unless it's written as one (a scheme or `www.`). `.zip` and
 * `.mov` are known for lookalike registrations (review bot on #104).
 */
const FILE_TLD = /\.(?:zip|mov|md|sh|rs|py|ps)$/;

/**
 * The origin of one whole word of a message that is a link or a bare domain (`splashy.sg`), after
 * trimming surrounding punctuation. Never a piece of a word, an email address, a host named only
 * inside a link's path, or a file name (review bot on #104).
 */
function siteOf(word: string): string | null {
  const w = word.replace(/^[(<"'“‘[]+/u, "").replace(/[)>"'”’\].,;:!?]+$/u, "");
  // `@` only matters before the path: an email, or `user@host` userinfo (the lookalike trick).
  // In the path or query (`/@coach`, `?email=…`) it doesn't (review bot on #104).
  if (/^(?:https?:\/\/)?[^/?#]*@/i.test(w) || !/^(?:https?:\/\/)?[^/?#\s]+\.[^/?#\s]+/i.test(w))
    return null;
  const origin = originOf(w);
  if (!origin) return null;
  const host = new URL(origin).hostname;
  if (!/\.(?:[a-z]{2,24}|xn--[a-z0-9-]+)$/.test(host)) return null;
  if (!/^(?:https?:\/\/|www\.)/i.test(w) && FILE_TLD.test(host)) return null;
  return origin;
}

/** Sites §5 grants add ("Always for this site"); not built yet. */
export async function grantedSites(_ctx: ToolContext): Promise<string[]> {
  return [];
}

/**
 * §3 task sites: origins (without `www.`) code parses from links and bare domains in the person's
 * own messages in this private chat within 24 hours, plus granted sites. A business name never
 * counts; group chats have none.
 */
export async function taskSites(ctx: ToolContext): Promise<Set<string>> {
  const sites = new Set<string>(await grantedSites(ctx));
  if (ctx.claims.scope.kind !== "private") return sites;
  const m = schema.messages;
  const rows = await withUser(ctx.db, ctx.claims.userId, (tx) =>
    tx
      .select({ text: m.text })
      .from(m)
      .where(
        and(
          eq(m.conversationId, ctx.claims.conversationId),
          eq(m.senderUserId, ctx.claims.userId),
          eq(m.forwarded, false),
          isNull(m.reaction),
          isNull(m.revisionOf),
          gte(m.sentAt, new Date(ctx.now.getTime() - 24 * 3_600_000)),
        ),
      ),
  );
  for (const r of rows)
    for (const word of (r.text ?? "").split(/\s+/)) {
      const site = siteOf(word);
      if (site) sites.add(site);
    }
  return sites;
}

/**
 * The step's frame origin is one of the task sites: the same scheme, host (`www.` aside, not a
 * subdomain) and port (review bot on #104).
 */
export const onTaskSite = (sites: ReadonlySet<string>, origin: string | undefined): boolean => {
  const o = origin ? originOf(origin) : null;
  return o !== null && sites.has(o);
};
