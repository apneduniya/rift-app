import { z } from "zod";

/**
 * Browsing for bookings (ADR-0033): the toolhost drives one browser session in its own VM with a
 * fixed set of typed steps. No step takes a script, a selector or a file: the model names elements
 * by the refs of the last snapshot. Everything the runner returns comes from pages Otie doesn't
 * control, so it is validated here and fenced as untrusted before it reaches the model.
 *
 * A step that commits something (presses a button that books, sends or pays) is `submit` only,
 * and only after the person's yes: the toolhost first `inspect`s the element, shows exactly that
 * on the approval card, and `submit` carries the same facts back so the runner refuses if the page
 * changed in between.
 */
const ref = z.string().regex(/^(f\d{1,4})?e\d{1,6}$/, "a ref from the last snapshot, e.g. e12");

const line = (max: number) =>
  z
    .string()
    .max(max * 4)
    .transform((s) => s.replace(/\s+/g, " ").trim().slice(0, max));

/** A value Otie typed or picked on this page, with the field's label (page text). */
export const EnteredSchema = z.strictObject({ label: line(80), value: line(200) });
export type Entered = z.infer<typeof EnteredSchema>;

/**
 * What pressing an element would commit, as the approval card shows it: the page's origin, the
 * element's label (page text), and everything Otie entered on the page. `payment`: the page asks
 * for card details or shows a payment form; Otie never pays (ADR-0010 `payment: never`).
 */
export const CommitSchema = z.strictObject({
  origin: z.url({ protocol: /^https?$/ }).max(300),
  label: line(120),
  entered: z.array(EnteredSchema).max(20),
  payment: z.boolean(),
});
export type Commit = z.infer<typeof CommitSchema>;

export const BrowseStepSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("open"), url: z.url({ protocol: /^https?$/ }).max(2000) }),
  z.strictObject({ op: z.literal("snapshot") }),
  z.strictObject({
    op: z.literal("click"),
    ref,
    /** The element's own frame's origin, as `origin` read it (ADR-0036): refused elsewhere. */
    origin: z.string().max(300).optional(),
  }),
  z.strictObject({
    op: z.literal("type"),
    ref,
    text: z.string().max(500),
    /** Press Enter after typing: only in a search box (anything else would send a form). */
    enter: z.boolean().optional(),
    /**
     * The origin of the field's own frame, as `origin` read it and the card showed (#41): the
     * runner refuses (`changed`) if the field is now in another.
     */
    origin: z.string().max(300).optional(),
  }),
  /** The origin of the frame an element is in (an iframe's, not the tab's): who can read it. */
  z.strictObject({
    op: z.literal("origin"),
    ref,
    /**
     * Also return the element's accessible name (ADR-0036 §4). Asked only in browser auto mode, so
     * an older toolhost, whose result schema has no `name`, never gets one back.
     */
    name: z.literal(true).optional(),
  }),
  z.strictObject({
    op: z.literal("select"),
    ref,
    option: z.string().min(1).max(200),
    /** The list's own frame's origin, as `origin` read it (#97): refused (`changed`) elsewhere. */
    origin: z.string().max(300).optional(),
  }),
  z.strictObject({ op: z.literal("back") }),
  z.strictObject({ op: z.literal("inspect"), ref }),
  z.strictObject({ op: z.literal("submit"), ref, expect: CommitSchema }),
]);
export type BrowseStep = z.infer<typeof BrowseStepSchema>;

export const BrowseErrorSchema = z.enum([
  /** No live session (never started, timed out, or closed). */
  "no_session",
  /** The ref isn't on the page any more: take a new snapshot. */
  "stale_ref",
  /** The step would send, book or pay: use submit (with the person's yes). */
  "needs_submit",
  /** Typing card details, or pressing a button on a payment page. */
  "payment",
  /** Only http(s) on the public internet. */
  "blocked_url",
  /** The page changed since the card was shown: inspect again for a new card. */
  "changed",
  /** The element can't take that step (typing into a button, a missing option). */
  "not_possible",
  "timeout",
  "error",
]);
export type BrowseError = z.infer<typeof BrowseErrorSchema>;

export const BrowseResultSchema = z.discriminatedUnion("ok", [
  z.strictObject({
    ok: z.literal(true),
    url: z.string().max(2000),
    title: line(200),
    /** The page as an accessibility tree with refs (`[ref=e12]`), cut to a size the model can read. */
    snapshot: z.string().max(40_000),
    truncated: z.boolean(),
    /** For `inspect`: what pressing that element would commit. */
    commit: CommitSchema.optional(),
    /** For `origin`: the element's frame's origin (`null` for a page with no web address). */
    origin: z.string().max(300).optional(),
    /** For `origin`: the element's accessible name, page text, cut to 80 characters (ADR-0036). */
    name: z.string().max(80).optional(),
  }),
  z.strictObject({ ok: z.literal(false), error: BrowseErrorSchema, detail: line(300).optional() }),
]);
export type BrowseResult = z.infer<typeof BrowseResultSchema>;

/** How much of a page's snapshot reaches the model. */
export const SNAPSHOT_CHARS = 24_000;
