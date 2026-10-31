import { uuidv7 } from "@rift/core";
import { schema, type Tx, withUser } from "@rift/db";
import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { fail, ok } from "../context.js";
import { riftTool } from "../registry.js";
import { isGroupTurn, ownDescriptor, PRIVATE_ONLY } from "./common.js";

const L = schema.lists;
const I = schema.listItems;

/** "Shopping", "our shopping list" and "Shopping List" are one list. */
const listKey = (name: unknown) =>
  sql`regexp_replace(lower(trim(${name})), '^(our|my|the)[[:space:]]+|[[:space:]]+list$', '', 'g')`;

async function findList(tx: Tx, name: string) {
  const [list] = await tx
    .select()
    .from(L)
    .where(sql`${listKey(L.name)} = ${listKey(name)}`)
    .orderBy(asc(L.createdAt))
    .limit(1);
  return list;
}

/** "Milk ", "milk" and "MILK" are the same item. */
const itemKey = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();

export const listAdd = riftTool({
  name: "list_add",
  description:
    "Add items to a list (shopping, packing…). Creates the list if it doesn't exist. Items already on the list aren't added twice; ticked ones go back on.",
  input: z.strictObject({
    list: z.string().min(1).max(60),
    items: z.array(z.string().min(1).max(120)).min(1).max(30),
  }),
  policy: ownDescriptor("list.write"),
  async run(ctx, args) {
    if (isGroupTurn(ctx)) return fail(PRIVATE_ONLY);
    return withUser(ctx.db, ctx.claims.userId, async (tx) => {
      let list = await findList(tx, args.list);
      if (!list) {
        const id = uuidv7();
        await tx.insert(L).values({ id, userId: ctx.claims.userId, name: args.list });
        list = await findList(tx, args.list);
      }
      if (!list) return fail("Couldn't create that list.");
      const existing = await tx
        .select({ id: I.id, text: I.text, done: I.done })
        .from(I)
        .where(eq(I.listId, list.id));
      const onList = new Map(existing.map((i) => [itemKey(i.text), i]));
      const added: string[] = [];
      const alreadyOnList: string[] = [];
      const backOnList: string[] = [];
      for (const text of args.items) {
        const key = itemKey(text);
        const item = onList.get(key);
        if (item?.done) {
          await tx.update(I).set({ done: false }).where(eq(I.id, item.id));
          onList.set(key, { ...item, done: false });
          backOnList.push(item.text);
        } else if (item) {
          const seen = [...added, ...alreadyOnList, ...backOnList];
          if (!seen.includes(item.text)) alreadyOnList.push(item.text);
        } else {
          const row = {
            id: uuidv7(),
            listId: list.id,
            text: text.trim(),
            addedBy: ctx.claims.userId,
          };
          await tx.insert(I).values(row);
          onList.set(key, { id: row.id, text: row.text, done: false });
          added.push(row.text);
        }
      }
      return ok({
        list: list.name,
        added,
        already_on_list: alreadyOnList,
        back_on_list: backOnList,
      });
    });
  },
});

export const listShow = riftTool({
  name: "list_show",
  description: "Show a list's items.",
  input: z.strictObject({ list: z.string().min(1).max(60) }),
  policy: ownDescriptor("memory.read"),
  async run(ctx, args) {
    if (isGroupTurn(ctx)) return fail(PRIVATE_ONLY);
    return withUser(ctx.db, ctx.claims.userId, async (tx) => {
      const list = await findList(tx, args.list);
      if (!list) {
        const names = await tx.select({ name: L.name }).from(L).limit(20);
        return fail(
          `No list called "${args.list}". Lists: ${names.map((n) => n.name).join(", ") || "none yet"}.`,
        );
      }
      const items = await tx
        .select()
        .from(I)
        .where(eq(I.listId, list.id))
        .orderBy(asc(I.createdAt));
      return ok({ list: list.name, items: items.map((i) => ({ text: i.text, done: i.done })) });
    });
  },
});

export const listCheck = riftTool({
  name: "list_check",
  description: "Tick off (or un-tick) an item on a list.",
  input: z.strictObject({
    list: z.string().min(1).max(60),
    item: z.string().min(1).max(120),
    done: z.boolean().optional(),
  }),
  policy: ownDescriptor("list.write"),
  async run(ctx, args) {
    if (isGroupTurn(ctx)) return fail(PRIVATE_ONLY);
    return withUser(ctx.db, ctx.claims.userId, async (tx) => {
      const list = await findList(tx, args.list);
      if (!list) return fail(`No list called "${args.list}".`);
      const rows = await tx
        .update(I)
        .set({ done: args.done ?? true })
        .where(and(eq(I.listId, list.id), sql`lower(${I.text}) = lower(${args.item})`))
        .returning({ id: I.id });
      return rows.length > 0
        ? ok({ updated: rows.length })
        : fail(`"${args.item}" isn't on ${list.name}.`);
    });
  },
});
