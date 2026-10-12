import { z } from "zod";

/**
 * The one structured output of a routine run or an ad-hoc page (updates-and-pages §3.3). The model
 * fills it through a tool, the toolhost validates it, and code renders it to WhatsApp or a web page.
 * Plain text everywhere: renderers escape; no Markdown, HTML or WhatsApp markup is interpreted.
 */
const Text = z.string().min(1).max(400);

export const SourceSchema = z.strictObject({
  label: z.string().min(1).max(60),
  ref: z.string().max(80).optional(),
  url: z.string().url().startsWith("https://").optional(),
});

export const ItemSchema = z.strictObject({
  type: z.literal("item"),
  title: Text,
  detail: Text.optional(),
  /** Already formatted in the user's zone ("4:00pm", "Fri 9am"). */
  when: z.string().max(40).optional(),
  who: z.string().max(60).optional(),
  badge: z.enum(["new", "changed", "due", "overdue", "done"]).optional(),
  source: SourceSchema.optional(),
});

export const ActionSchema = z.strictObject({
  label: z.string().min(1).max(40),
  do: z.discriminatedUnion("kind", [
    /** Replayed as if the user typed it. */
    z.strictObject({ kind: z.literal("ask"), prompt: z.string().min(1).max(200) }),
    /** Toolhost-created approval item (ADR-0010 §3); the model can't invent one. */
    z.strictObject({ kind: z.literal("needs_ok"), id: z.string().min(1) }),
    z.strictObject({ kind: z.literal("page") }),
  ]),
});

export const BlockSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("heading"), text: z.string().min(1).max(80) }),
  z.strictObject({ type: z.literal("text"), text: Text }),
  z.strictObject({ type: z.literal("bullets"), items: z.array(Text).min(1).max(12) }),
  ItemSchema,
  z.strictObject({
    type: z.literal("table"),
    columns: z.array(z.string().max(30)).min(1).max(5),
    rows: z.array(z.array(z.string().max(80)).max(5)).max(40),
  }),
  z.strictObject({
    type: z.literal("callout"),
    tone: z.enum(["info", "warning", "urgent"]),
    text: Text,
  }),
  z.strictObject({ type: z.literal("actions"), items: z.array(ActionSchema).min(1).max(5) }),
]);

export const ResultDocSchema = z.strictObject({
  v: z.literal(1),
  title: z.string().min(1).max(80),
  sections: z
    .array(
      z.strictObject({
        key: z.string().min(1).max(30),
        title: z.string().max(60).optional(),
        blocks: z.array(BlockSchema).max(30),
      }),
    )
    .max(10),
});

export type ResultDoc = z.infer<typeof ResultDocSchema>;
export type ResultBlock = z.infer<typeof BlockSchema>;
export type ResultItem = z.infer<typeof ItemSchema>;
