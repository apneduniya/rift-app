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
  /\b(?:[STFGM]\d{7}[A-Z]|[A-Z]{5}\d{4}[A-Z]|\d{3}-\d{2}-\d{4}|(?<!\d[ -]?)\d{4}[ -]\d{4}[ -]\d{4}(?![ -]?\d))\b/i;
/** 13 to 19 digits, spaces or dashes between groups. */
const CARD = /\b\d(?:[ -]?\d){12,18}\b/g;

/**
 * Sensitive classes a value shows on its own, conservatively: a card number that passes Luhn, an
 * ID number in a known format, a full date in a past year. Addresses, passwords and health come
 * from memory (`memoryMatch`), not guessed from text.
 */
export function sensitiveIn(text: string, now: Date): SensitiveClass[] {
  const found = new Set<SensitiveClass>();
  for (const m of text.matchAll(CARD)) if (luhn(m[0].replace(/\D/g, ""))) found.add("bank_or_card");
  if (ID_NUMBER.test(text)) found.add("id_number");
  for (const m of text.matchAll(FULL_DATE)) {
    const year = Number(m[1] ?? m[2] ?? m[3] ?? m[4]);
    if (year < now.getUTCFullYear()) found.add("date_of_birth");
  }
  return [...found];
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
const ADDRESS = /\b(address|lives? at|live in|postcode|postal code)\b/i;
const SECRET = /\b(password|passcode|pin|otp)\b/i;

/**
 * Where a typed value sits in the person's memory (§2 rule 2, §4): `null` when no fact holds it
 * as whole words. `trusted` only when every fact holding it is confirmed, from the person
 * directly (`user_direct`), and has no source from a tainted turn. `classes`: rule 1 classes
 * those facts carry, else `private`.
 */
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
          sql`${f.statement} ilike ${`%${v.replace(/[%_\\]/g, "")}%`}`,
        ),
      )
      .limit(50),
  );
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
    trusted: held.every((r) => r.status === "confirmed" && r.trust === "user_direct" && !r.tainted),
    classes: classes.size ? [...classes] : ["private"],
  };
}

/** Names memory knows (people, schools, places): what a steered link must not carry (§2 rule 3). */
export async function memoryNames(ctx: ToolContext): Promise<string[]> {
  const rows = await withUser(ctx.db, ctx.claims.userId, (tx) =>
    tx.select({ name: schema.entities.displayName }).from(schema.entities).limit(500),
  );
  return rows.map((r) => r.name.trim()).filter((n) => n.length >= 3);
}

/**
 * §2 rule 3: a steered link's full text, decoded, carries a memory name or a sensitive value that
 * isn't word for word in the person's message this turn.
 */
export function steeredLeak(ctx: ToolContext, url: string, names: readonly string[]): boolean {
  let text = url;
  try {
    text = decodeURIComponent(url.replace(/\+/g, " "));
  } catch {
    // Malformed escapes: check the text as written.
  }
  const said = ownWords(ctx).join("\n");
  const leaks = names.some((n) => hasWhole(text, n) && !hasWhole(said, n));
  return leaks || sensitiveIn(text, ctx.now).length > sensitiveIn(said, ctx.now).length;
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

/** A link or a bare domain (`splashy.sg`): a dot-separated name ending in letters. */
const SITE =
  /(?:https?:\/\/)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}(?=[/:?#\s]|$)/gi;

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
    for (const hit of (r.text ?? "").matchAll(SITE)) {
      const host = hostOf(hit[0]);
      if (host) sites.add(host);
    }
  return sites;
}

/** The step's frame origin is one of the task sites (its host, `www.` aside; not a subdomain). */
export const onTaskSite = (sites: ReadonlySet<string>, origin: string | undefined): boolean => {
  const host = origin ? hostOf(origin) : null;
  return host !== null && sites.has(host);
};
