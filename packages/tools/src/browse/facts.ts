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
/** Day, month and year (any common order); only a past year reads as a birth date. */
const FULL_DATE = new RegExp(
  `\\b(?:\\d{1,2}[/.-]\\d{1,2}[/.-](\\d{4})|(\\d{4})-\\d{1,2}-\\d{1,2}|\\d{1,2}\\s+(?:${MONTHS})[a-z]*\\.?,?\\s+(\\d{4})|(?:${MONTHS})[a-z]*\\.?\\s+\\d{1,2},?\\s+(\\d{4}))\\b`,
  "gi",
);
/** Singapore NRIC/FIN, India PAN, US SSN, Aadhaar (12 digits in fours). */
const ID_NUMBER =
  /\b(?:[STFGM]\d{7}[A-Z]|[A-Z]{5}\d{4}[A-Z]|\d{3}-\d{2}-\d{4}|(?<!\d[ -]?)\d{4}[ -]\d{4}[ -]\d{4}(?![ -]?\d))\b/gi;
/** 13 to 19 digits, spaces or dashes between groups. */
const CARD = /\b\d(?:[ -]?\d){12,18}\b/g;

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
export function sensitiveValues(text: string, now: Date): { cls: SensitiveClass; key: string }[] {
  const out: { cls: SensitiveClass; key: string }[] = [];
  for (const m of text.matchAll(CARD)) {
    const digits = m[0].replace(/\D/g, "");
    if (luhn(digits)) out.push({ cls: "bank_or_card", key: digits });
  }
  for (const m of text.matchAll(ID_NUMBER))
    out.push({ cls: "id_number", key: m[0].replace(/[\s-]/g, "").toUpperCase() });
  for (const m of text.matchAll(FULL_DATE)) {
    const year = Number(m[1] ?? m[2] ?? m[3] ?? m[4]);
    if (year < now.getUTCFullYear())
      out.push({ cls: "date_of_birth", key: m[0].toLowerCase().replace(/\s+/g, " ") });
  }
  return out;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** `value` as whole words in `text`, any case. */
const hasWhole = (text: string, value: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}])${escape(value)}(?![\\p{L}\\p{N}])`, "iu").test(text);

/** The person's own words this turn (not a forward, group message, reaction or edit). */
export const ownWords = (ctx: ToolContext): string[] =>
  ctx.triggers.filter((t) => t.fromUser && !t.reaction && !t.revisionOf).map((t) => t.text);

/** Words in a fact that mark it as one of §2 rule 1's classes. */
const ADDRESS = /\b(address|lives? at|live in|postcode|postal code)\b/i;
const SECRET = /\b(password|passcode|pin|otp)\b/i;

/**
 * Where a typed value sits in the person's memory (§2 rule 2, §4): `null` when no fact holds it
 * as whole words. `trusted` only when every fact holding it is confirmed, from the person
 * directly (`user_direct`), and has no source from a tainted turn. `classes`: rule 1 classes
 * those facts carry, else `private`.
 */
const MATCH_LIMIT = 200;

export async function memoryMatch(
  ctx: ToolContext,
  value: string,
): Promise<{ trusted: boolean; classes: string[] } | null> {
  const v = value.trim();
  if (v.length < 3) return null;
  const f = schema.memoryFacts;
  const rows = await withUser(ctx.db, ctx.claims.userId, (tx) =>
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
          // `%`, `_` and `\` are escaped, not dropped, so the value is matched as written.
          sql`${f.statement} ilike ${`%${v.replace(/[\\%_]/g, (c) => `\\${c}`)}%`}`,
        ),
      )
      .orderBy(f.id)
      .limit(MATCH_LIMIT),
  );
  // Too many facts hold it to read them all: never call that trusted (review bot on #104).
  const capped = rows.length === MATCH_LIMIT;
  const held = rows.filter((r) => hasWhole(r.statement, v));
  if (held.length === 0) return null;
  const classes = new Set<string>();
  for (const r of held) {
    if (r.kind === "health" || r.sensitive === "health") classes.add("health");
    if (r.sensitive === "money") classes.add("bank_or_card");
    if (ADDRESS.test(r.statement)) classes.add("home_address");
    if (SECRET.test(r.statement)) classes.add("password_or_code");
  }
  return {
    trusted:
      !capped &&
      held.every((r) => r.status === "confirmed" && r.trust === "user_direct" && !r.tainted),
    classes: classes.size ? [...classes] : ["private"],
  };
}

/** Runs of capitalised words in a fact ("Greenwood Primary", "Aarav"), without a trailing 's. */
const PROPER = /\p{Lu}[\p{L}\p{N}'’-]*(?:\s+\p{Lu}[\p{L}\p{N}'’-]*)*/gu;
/** Long numbers in a fact (a phone, an account number). */
const LONG_NUMBER = /\d(?:[ -]?\d){5,}/g;

/**
 * Values memory knows that a steered link must not carry (§2 rule 3): entity names, plus the
 * names and long numbers in the person's facts. Facts matter most: `memory_write` saves facts,
 * not entities (review bot on #104).
 */
export async function memoryNames(ctx: ToolContext): Promise<string[]> {
  const [entities, facts] = await withUser(ctx.db, ctx.claims.userId, (tx) =>
    Promise.all([
      tx.select({ name: schema.entities.displayName }).from(schema.entities).limit(500),
      tx
        .select({ statement: schema.memoryFacts.statement })
        .from(schema.memoryFacts)
        .where(
          sql`${schema.memoryFacts.status} in ('proposed','inferred','confirmed','quarantined')`,
        )
        .limit(2000),
    ]),
  );
  const names = new Set(entities.map((r) => r.name.trim()));
  for (const { statement } of facts) {
    for (const m of statement.matchAll(PROPER)) names.add(m[0].replace(/['’]s$/u, "").trim());
    for (const m of statement.matchAll(LONG_NUMBER)) names.add(m[0]);
  }
  return [...names].filter((n) => n.length >= 3);
}

/**
 * A link as written and decoded. Each run of `%XX` escapes is decoded on its own (a malformed
 * run falls back to byte by byte), so one stray `%` can't switch decoding off for the whole link
 * (review bot on #104).
 */
function linkTexts(url: string): string[] {
  const spaced = url.replace(/\+/g, " ");
  const decoded = spaced.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run.replace(/%([0-9a-f]{2})/gi, (_, h: string) =>
        String.fromCharCode(parseInt(h, 16)),
      );
    }
  });
  return [url, decoded];
}

/**
 * §2 rule 3: a steered link's full text, decoded, carries a memory name or a sensitive value that
 * isn't word for word in the person's message this turn.
 */
export function steeredLeak(ctx: ToolContext, url: string, names: readonly string[]): boolean {
  const said = ownWords(ctx).join("\n");
  const saidKeys = new Set(sensitiveValues(said, ctx.now).map((v) => v.key));
  return linkTexts(url).some(
    (text) =>
      names.some((n) => hasWhole(text, n) && !hasWhole(said, n)) ||
      // Each value on its own: a value the person said this turn excuses only that value.
      sensitiveValues(text, ctx.now).some((v) => !saidKeys.has(v.key)),
  );
}

const hostOf = (raw: string): string | null => {
  try {
    const u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return u.hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
};

/**
 * The host of one whole word of a message that is a link or a bare domain (`splashy.sg`), after
 * trimming surrounding punctuation. Never a piece of a word, an email address, or a host named
 * only inside a link's path (review bot on #104).
 */
function siteOf(word: string): string | null {
  const w = word.replace(/^[(<"'“‘[]+/u, "").replace(/[)>"'”’\].,;:!?]+$/u, "");
  if (w.includes("@") || !/^(?:https?:\/\/)?[^/?#\s]+\.[^/?#\s]+/i.test(w)) return null;
  const host = hostOf(w);
  return host && /\.(?:[a-z]{2,24}|xn--[a-z0-9-]+)$/.test(host) ? host : null;
}

/** Sites §5 grants add ("Always for this site"); not built yet. */
export async function grantedSites(_ctx: ToolContext): Promise<string[]> {
  return [];
}

/**
 * §3 task sites: hosts (without `www.`) code parses from links and bare domains in the person's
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
      const host = siteOf(word);
      if (host) sites.add(host);
    }
  return sites;
}

/** The step's frame origin is one of the task sites (its host, `www.` aside; not a subdomain). */
export const onTaskSite = (sites: ReadonlySet<string>, origin: string | undefined): boolean => {
  const host = origin ? hostOf(origin) : null;
  return host !== null && sites.has(host);
};
