import { uuidv7 } from "@rift/core";
import { forgetFact, schema, withUser } from "@rift/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { fail, ok, type ToolContext } from "../context.js";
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
    .describe("One fact, as a short sentence about the user or their family."),
  kind: z.enum(KINDS),
  evidence_quote: z
    .string()
    .min(2)
    .max(300)
    .describe("The exact words from the user's message this fact comes from."),
  sensitive: z
    .enum(["health", "money", "religion", "family_problem", "work"])
    .optional()
    .describe("Set only if the user stated something in these areas; such facts stay private."),
  share_with_household: z.boolean().optional().describe("Only if the user asked to share it."),
});

/** Finds the user message that contains the quote: the grounding check is code, not model. */
function groundedIn(ctx: ToolContext, quote: string) {
  const q = normalise(quote);
  return ctx.triggers.find((m) => normalise(m.text).includes(q));
}

export const memoryWrite = riftTool({
  name: "memory_write",
  description:
    "Remember a lasting fact the user told you (people, routines, preferences). Quote their exact words. Don't save one-off details.",
  input: WriteInput,
  policy: ownDescriptor("memory.write"),
  async run(ctx, args) {
    const source = groundedIn(ctx, args.evidence_quote);
    const group = ctx.claims.scope.kind === "group" ? ctx.claims.scope.groupId : null;
    const fromUser = source?.fromUser === true && !group;
    if (NEEDS_USER_WORDS.has(args.kind) && !fromUser) {
      return fail(
        "Only save this if the user says it themselves in their private chat. Ask them to confirm instead.",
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
