import { uuidv7 } from "@rift/core";
import { forgetFact, schema, withUser } from "@rift/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { fail, ok, type TriggerMessage } from "../context.js";
import { riftTool } from "../registry.js";
import { isGroupTurn, normalise, ownDescriptor, PRIVATE_ONLY, sha256 } from "./common.js";

const KINDS = [
  "identity",
  "relationship",
  "preference",
  "schedule",
  "goal",
  "commitment",
  "contact",
  "health",
  "standing_instruction",
  "other",
] as const;

/** Kinds that change what Rift does or who it contacts: only from the user's own words (ADR-0008). */
const NEEDS_USER_WORDS = new Set(["standing_instruction", "contact", "identity", "relationship"]);

const WriteInput = z.strictObject({
  statement: z
    .string()
    .min(3)
    .max(300)
    .describe(
      "One fact, as a short sentence about the user or their family, in the user's own words where you can.",
    ),
  kind: z.enum(KINDS),
  evidence_quote: z
    .string()
    .min(2)
    .max(300)
    .describe(
      "The user's exact words this fact comes from: a few whole words, including any names, numbers or addresses in the statement.",
    ),
  sensitive: z
    .enum(["health", "money", "religion", "family_problem", "work"])
    .optional()
    .describe("Set only if the user stated something in these areas; such facts stay private."),
  share_with_household: z.boolean().optional().describe("Only if the user asked to share it."),
});

/** Punctuation and emoji a sentence puts around a word; anything else is part of the word. */
const AROUND = String.raw`\p{Extended_Pictographic}\u{FE0F}\u{200D}\u{1F3FB}-\u{1F3FF}`;
const LEAD_CHAR = new RegExp(String.raw`^[${AROUND}"'([{<¿¡]$`, "u");
const TAIL = new RegExp(String.raw`^[${AROUND}.,;:!?)\]}>"'…]$`, "u");
/**
 * The word without what's around it. The tail is popped one character at a time, not matched
 * with `[…]+$`, which retries at every position and is quadratic on a long run of dots (review
 * bot on #80).
 */
function trimWord(w: string): string {
  const cs = [...w];
  let a = 0;
  let b = cs.length;
  for (;;) {
    while (a < b && LEAD_CHAR.test(cs[a] ?? "")) a++;
    while (b > a && TAIL.test(cs[b - 1] ?? "")) b--;
    // WhatsApp *bold* and ~strike~ come off only in pairs: a lone `*` or `~` can start an email
    // local part, so `*billing@…` stays its own address (review bot on #80). Indices, not slices,
    // so a long run of them is read once (review bot on #80).
    const c = cs[a];
    if (b - a > 2 && (c === "*" || c === "~") && cs[b - 1] === c) {
      a++;
      b--;
      continue;
    }
    return cs.slice(a, b).join("");
  }
}

/** A number, address, link or handle: always one unit, never split (`keyTerms`). */
const KEY_LIKE = /\p{N}|@|[\p{L}\p{N}][./][\p{L}\p{N}]/u;

/** Chinese and Japanese write without spaces: split those runs into words, bar `KEY_LIKE` ones. */
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const cjkWords = new Intl.Segmenter("zh", { granularity: "word" });
/** A link or a domain (which may itself be written in Chinese): kept whole in Chinese text. */
const LINK_LIKE = /:\/\/|[\p{L}\p{N}]\.[\p{L}]/u;
/**
 * The parts of Chinese or Japanese text that are their own unit: an email ("学校的邮箱是
 * office@school.example") and a number with its sign ("我有2个孩子", "电话0091-223344",
 * "费用是-500元"). Emails first, so one is never cut at its digits, and with every character an
 * address may start with ("=billing@…"), so none is dropped (review bot on #80).
 * An address only starts where a run of those characters starts, so a long run with no `@` is
 * read once, not once per character (linear, not quadratic: review bot on #80).
 */
const KEY_SPAN =
  /(?<![A-Za-z0-9.!#$%&'*+/=?^_`{|}~-])[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+|\p{Sc}?[+\-−－＋]?\p{Sc}?\p{N}(?:[\p{N}.:/+-]*\p{N})?\p{Sc}?/gu;
const hasEmail = (w: string) =>
  /(?<![A-Za-z0-9.!#$%&'*+/=?^_`{|}~-])[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+\.[A-Za-z]/.test(
    w,
  );

const seg = (s: string): string[] =>
  [...cjkWords.segment(s)].filter((x) => x.isWordLike).map((x) => x.segment);

/**
 * A Chinese or Japanese run as words. A link, email or domain stays whole; a number is cut out as
 * its own unit and the text around it is split into words, so "我有2个孩子" is 我 / 有 / 2 / 个 /
 * 孩子 and can be grounded (review bot on #80), while 0091-223344 still never matches 223344-0091.
 */
function cjkUnits(w: string): string[] {
  // A link stays whole even with an email in it (its host, path and query are what change).
  if (/:\/\//.test(w) || (!hasEmail(w) && LINK_LIKE.test(w))) return [w];
  const out: string[] = [];
  let at = 0;
  for (const m of w.matchAll(KEY_SPAN)) {
    out.push(...seg(w.slice(at, m.index)), m[0]);
    at = m.index + m[0].length;
  }
  out.push(...seg(w.slice(at)));
  return out;
}

/**
 * The text's words as written, lower-cased, with only the punctuation and emoji a sentence puts
 * around them trimmed: "Cc anna@school.example, now!" → ["cc", "anna@school.example", "now"]. An
 * address, number or link stays one unit, so `billing.school@example.com` never matches
 * `billing@school.example.com`, and a `_`, `-`, `+` or `=` at either end stays part of it.
 */
const words = (text: string): string[] =>
  text.replace(/[‘’]/g, "'").toLowerCase().split(/\s+/).map(trimWord);

const units = (text: string): string[] =>
  words(text)
    .flatMap((w) => (CJK.test(w) ? cjkUnits(w) : [w]))
    .filter(Boolean);

/** Letters and digits only: "Aarav's bus, 7:10" → ["aarav", "s", "bus", "7", "10"]. */
const tokens = (text: string): string[] =>
  units(text).flatMap((u) => u.match(/[\p{L}\p{N}]+/gu) ?? []);

/** The quote appears in the text as whole words, in order ("so" is not in "sort"). */
const hasWords = (text: string, quote: string): boolean => {
  const q = units(quote);
  return q.length > 0 && ` ${units(text).join(" ")} `.includes(` ${q.join(" ")} `);
};

/**
 * The sentences of `text` that hold the quote: split after . ! ? ; and their CJK forms, and on new
 * lines. If the quote spans sentences, the whole text.
 */
function sentencesOf(text: string, quote: string): string[] {
  const parts = text.split(/(?<=[.!?;。！？；])\s+|(?<=[。！？；])|\n+/u);
  const holding = parts.filter((s) => hasWords(s, quote));
  return holding.length > 0 ? holding : [text];
}

/** Three words is the shortest fact a person says ("Leo is 7"); less grounds nothing. */
const MIN_QUOTE_WORDS = 3;

/** Words a faithful rewrite may add or drop ("my son" → "the user's son"); never a direction word. */
const FILLER = new Set(
  "a an the is am are be has have and that this they them their his her its our your you can user mine my i s m of in on at".split(
    " ",
  ),
);

/**
 * Words a person adds around an instruction that don't change it. For strict kinds every other
 * word of the sentence the quote comes from must be in the statement (`ownWordsFor`).
 */
const COURTESY = new Set(
  "please pls plz thanks thank thx ok okay hi hey hello also just otie rift".split(" "),
);

/** Words that flip, widen or narrow an instruction: the statement and the quote must carry the same ones. */
const NEGATORS = new Set(
  "was were had will would used never not no don't dont doesn't didn't won't can't cannot isn't aren't stop always except unless without avoid skip only instead nor neither hardly nobody nothing none mat nahi nahin na if when whether should said says say asked asks maybe perhaps might kya agar 如果 吗 是否 要不要 也许 不 不要 不用 没 没有 别 勿 从不 从来不 永远 总是 只 只有 除了".split(
    " ",
  ),
);
/** A negator: one of `NEGATORS`, or any contraction ending in n't ("shouldn't", "mustn't"). */
const isNegator = (w: string) =>
  NEGATORS.has(w) ||
  w.endsWith("n't") ||
  // Chinese negators the segmenter joins to their verb (不能, 不想, 不是, 没去, 别发) (review bot on #80).
  (CJK.test(w) && /^[不没別别勿]|不/u.test(w));
const negators = (u: string[]) => [...new Set(u.filter(isNegator))].toSorted().join(" ");

/**
 * What the statement adds that only the user's own words may vouch for: numbers, emails, links
 * and handles (any word with a digit, `@`, or an inner `.` or `/`), kept whole, and names
 * (capitalised words after the first). Each has to be in the quote as the same unit.
 */
function keyTerms(statement: string): string[] {
  const raw = statement.split(/\s+/).filter(Boolean);
  return raw.flatMap((w, i) => {
    const [u] = words(w);
    if (!u) return [];
    // In Chinese or Japanese text, only the numbers are key terms (as `cjkUnits` cuts them out).
    if (CJK.test(u) && !/:\/\//.test(u) && (hasEmail(u) || !LINK_LIKE.test(u)))
      return u.match(KEY_SPAN) ?? [];
    if (KEY_LIKE.test(u)) return [u];
    if (/^[^\p{L}]*\p{Lu}/u.test(w) && u !== "i") {
      // The first word counts too when it isn't a common one: statements start with the person's
      // name ("Anna is allergic to peanuts"), and that name must be in the quote (review bot on #80).
      if (i > 0 || !(FILLER.has(u) || COURTESY.has(u) || isNegator(u))) return [u];
    }
    return [];
  });
}

/** `wanted` appears in `seq` in the same order, not necessarily side by side. */
const inOrder = (wanted: string[], seq: string[]): boolean => {
  let at = 0;
  for (const w of wanted) {
    at = seq.indexOf(w, at) + 1;
    if (at === 0) return false;
  }
  return true;
};

/**
 * The user's own message this turn that the quote comes from, when the quote also backs the
 * statement (OT-007). The grounding check is code, not model: the quote is at least three whole
 * words of a message the user typed (not a forward, a reaction or an edit, as in `urlGrounded`);
 * every number, address, link and name in the statement is in the quote as the same unit; the
 * two carry the same negators and tense words ("never", "don't", "always", "was", "will"…); and
 * the statement's other words (bar `FILLER`) are all in the quote, so "allergic to cats" can't
 * back "allergic to peanuts", and for `strict` kinds (that change what Otie does) in the same
 * order, with the quote's whole sentence kept. Anything less is not
 * `user_direct` (ADR-0008).
 */
export function ownWordsFor(
  triggers: readonly TriggerMessage[],
  quote: string,
  statement: string,
  strict = false,
): TriggerMessage | undefined {
  const quotedUnits = units(quote);
  if (quotedUnits.length < MIN_QUOTE_WORDS) return undefined;
  const inQuote = new Set(quotedUnits);
  const keys = keyTerms(statement);
  if (!keys.every((t) => inQuote.has(t))) return undefined;
  const stated = units(statement);
  if (negators(stated) !== negators(quotedUnits)) return undefined;
  const marked = new Set(keys);
  const order = stated.filter((u) => marked.has(u) || isNegator(u));
  if (strict && !inOrder(order, quotedUnits)) return undefined;
  const quoted = new Set(tokens(quote));
  const content = tokens(statement).filter((t) => !FILLER.has(t));
  const found = content.filter((t) => quoted.has(t)).length;
  // Every content word in the quote, for every kind: "at least half" let a word from elsewhere
  // in the message swap the fact ("Leo is allergic to cats, peanuts are fine" → "… to peanuts";
  // review bot on #80). A paraphrase saves as inferred.
  if (found < content.length) return undefined;
  // Strict kinds keep the quote's word order too, so the person's words can't be reassembled into
  // another instruction ("forward mail from billing@… to me" → "forward mail to billing@…"); and
  // from/for/with are not filler, since they carry direction (review bot on #80).
  if (strict && !inOrder(content, tokens(quote))) return undefined;
  return triggers
    .filter((t) => t.fromUser && !t.reaction && !t.revisionOf)
    .find((t) => {
      if (!hasWords(t.text, quote)) return false;
      // The sentence the quote comes from carries the statement's negators: a quote that starts
      // after the person's "don't" ("don't cc billing@…" → "cc billing@…") grounds nothing, while
      // a "don't" in another sentence of the message doesn't block it (review bot on #80).
      const want = negators(stated);
      // Negators, conditions and reported or asked words ("if", "said", "should", 如果, 吗) must
      // match too, and a strict fact never comes from a question: "my friend said always cc …,
      // should I?" is not the person's instruction (review bot on #80).
      const holding = sentencesOf(t.text, quote).filter((s) => !(strict && /[?？]\s*$/u.test(s)));
      // For strict kinds the statement also keeps every word of that sentence: dropping a part
      // ("Forward mail from Anna's teacher to Anna" → "Forward mail to Anna", "… after Anna checks
      // the invoice", "Ravi is my daughter's teacher" → "Ravi is my daughter") widens or changes it
      // (review bot on #80). Only filler and courtesy words may go.
      const inStatement = new Set(tokens(statement));
      const whole = (s: string) =>
        tokens(s).every((w) => FILLER.has(w) || COURTESY.has(w) || inStatement.has(w));
      if (!holding.some((s) => negators(units(s)) === want && (!strict || whole(s)))) return false;
      const said = new Set(tokens(t.text));
      return content.every((w) => said.has(w));
    });
}

export const memoryWrite = riftTool({
  name: "memory_write",
  description:
    "Remember a lasting fact the user told you (people, routines, preferences). Quote their exact words. Don't save one-off details.",
  input: WriteInput,
  policy: ownDescriptor("memory.write"),
  async run(ctx, args) {
    const own = ownWordsFor(
      ctx.triggers,
      args.evidence_quote,
      args.statement,
      NEEDS_USER_WORDS.has(args.kind),
    );
    // Provenance only: an ungrounded fact still points at the message it was quoted from.
    const source = own ?? ctx.triggers.find((m) => hasWords(m.text, args.evidence_quote));
    const group = ctx.claims.scope.kind === "group" ? ctx.claims.scope.groupId : null;
    const fromUser = own !== undefined && !group;
    if (NEEDS_USER_WORDS.has(args.kind) && !fromUser) {
      return fail(
        // Only the current turn's messages count, so a "yes" to Otie's question can't ground it
        // (review bot on #80): the user has to say the fact itself.
        "Only save this if the user says it themselves, in their own words, in their private chat. A yes to your question isn't enough: ask them to tell you it directly, then save it quoting their words.",
      );
    }
    if (ctx.claims.run.kind === "automation" && fromUser) {
      return fail("Scheduled runs can't save confirmed facts. Mention it in the result instead.");
    }
    const now = ctx.now;
    const status = fromUser ? "confirmed" : "inferred";
    const trust = group ? "group_message" : fromUser ? "user_direct" : "agent_inference";
    const sensitive = args.sensitive ?? (args.kind === "health" ? "health" : null);

    return withUser(
      ctx.db,
      ctx.claims.userId,
      async (tx) => {
        let householdId: string | null = null;
        if (!group && args.share_with_household && !sensitive) {
          const [m] = await tx
            .select({ id: schema.householdMembers.householdId })
            .from(schema.householdMembers)
            .where(eq(schema.householdMembers.userId, ctx.claims.userId))
            .limit(1);
          householdId = m?.id ?? null;
        }
        const visibility = group ? "group" : householdId ? "household" : "private";
        const place = {
          ownerUserId: group ? null : ctx.claims.userId,
          householdId,
          groupId: group,
          visibility,
        } as const;
        const hash = sha256(normalise(args.statement));
        const [existing] = await tx
          .select({ id: schema.memoryFacts.id })
          .from(schema.memoryFacts)
          .where(
            and(
              eq(schema.memoryFacts.statementHash, hash),
              sql`${schema.memoryFacts.status} in ('proposed','inferred','confirmed')`,
            ),
          )
          .limit(1);
        if (existing) return ok({ already_known: true, fact_id: existing.id });

        const sourceRefId = uuidv7();
        const factId = uuidv7();
        await tx.insert(schema.sourceRefs).values({
          id: sourceRefId,
          ...place,
          sourceType: group ? "group_message" : "message",
          sourceId: source?.id ?? ctx.claims.turnId,
          trust,
          observedAt: now,
          turnId: ctx.claims.turnId,
          taintedTurn: ctx.claims.tainted,
        });
        await tx.insert(schema.memoryFacts).values({
          id: factId,
          ...place,
          statement: args.statement,
          statementHash: hash,
          kind: args.kind,
          sensitiveClass: sensitive,
          status,
          confidence: fromUser ? 0.95 : 0.6,
          observedAt: now,
          lastSeenAt: now,
          ...(fromUser ? { lastConfirmedAt: now } : {}),
          primarySourceId: sourceRefId,
        });
        await tx
          .insert(schema.memoryFactSources)
          .values({ factId, sourceId: sourceRefId, evidenceQuote: args.evidence_quote });
        if (fromUser)
          ctx.receipts.push(sensitive ? `${args.statement} (private, only you)` : args.statement);
        return ok({ saved: true, fact_id: factId, status });
      },
      ctx.claims.scope,
    );
  },
});

export const memorySearch = riftTool({
  name: "memory_search",
  description:
    "Search what you know about the user and their family. Facts marked 'inferred' are guesses: say 'I think…'.",
  input: z.strictObject({
    query: z.string().min(1).max(200),
    limit: z.number().int().min(1).max(10).optional(),
  }),
  policy: ownDescriptor("memory.read"),
  // A fact saved in a tainted turn (any of its sources) may hold outside text (ADR-0010 as built).
  untrustedResult: (data) =>
    (data as { facts?: { saved_from_outside_content?: boolean }[] }).facts?.some(
      (f) => f.saved_from_outside_content,
    ) === true,
  async run(ctx, args) {
    const f = schema.memoryFacts;
    const tainted = sql<boolean>`(exists (
      select 1 from app.memory_fact_sources fs
      join app.source_refs sr on sr.id = fs.source_id
      where fs.fact_id = ${f.id} and sr.tainted_turn
    ) or exists (
      select 1 from app.source_refs ps where ps.id = ${f.primarySourceId} and ps.tainted_turn
    ))`;
    return withUser(
      ctx.db,
      ctx.claims.userId,
      async (tx) => {
        const tsq = sql`websearch_to_tsquery('simple', ${args.query})`;
        let rows = await tx
          .select({
            id: f.id,
            statement: f.statement,
            status: f.status,
            observedAt: f.observedAt,
            tainted,
          })
          .from(f)
          .where(sql`to_tsvector('simple', ${f.statement}) @@ ${tsq}`)
          .orderBy(sql`ts_rank(to_tsvector('simple', ${f.statement}), ${tsq}) desc`)
          .limit(args.limit ?? 8);
        if (rows.length === 0) {
          rows = await tx
            .select({
              id: f.id,
              statement: f.statement,
              status: f.status,
              observedAt: f.observedAt,
              tainted,
            })
            .from(f)
            .where(sql`${f.statement} ilike ${`%${args.query.replace(/[%_]/g, "")}%`}`)
            .orderBy(desc(f.observedAt))
            .limit(args.limit ?? 8);
        }
        if (rows.length > 0) {
          await tx.insert(schema.turnMemoryUse).values(
            rows.map((r, i) => ({
              turnId: ctx.claims.turnId,
              userId: ctx.claims.userId,
              factId: r.id,
              rank: i + 1,
            })),
          );
        }
        return ok({
          facts: rows.map((r) => ({
            id: r.id,
            fact: r.statement,
            certainty: r.status === "confirmed" ? "confirmed" : "inferred",
            noted: r.observedAt.toISOString().slice(0, 10),
            ...(r.tainted ? { saved_from_outside_content: true } : {}),
          })),
        });
      },
      ctx.claims.scope,
    );
  },
});

export const memoryForget = riftTool({
  name: "memory_forget",
  description: 'Forget a fact when the user asks ("forget that"). Use the id from memory_search.',
  input: z.strictObject({ fact_id: z.string().uuid() }),
  policy: ownDescriptor("memory.write"),
  async run(ctx, args) {
    if (isGroupTurn(ctx)) return fail(PRIVATE_ONLY);
    const done = await withUser(ctx.db, ctx.claims.userId, (tx) => forgetFact(tx, args.fact_id));
    return done
      ? ok({ forgotten: true })
      : fail("I couldn't find that fact, or it isn't the user's to forget.");
  },
});
