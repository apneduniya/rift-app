import {
  agoText,
  childKeys,
  dueText,
  findFeedUrls,
  mergeSchoolItems,
  normaliseFeedUrl,
  SCHOOL_KINDS,
  SCHOOL_STALE_MS,
  type SchoolEntry,
  type SchoolMerged,
  schoolSections,
  toUtc,
  uuidv7,
} from "@rift/core";
import { schoolFeedUrlHash, sealSchoolFeedUrl } from "@rift/crypto";
import {
  addSchoolFeed,
  FamilyError,
  fileSchoolItems,
  myFamily,
  requestSchoolRefresh,
  schema,
  type SchoolChildRow,
  schoolChildren,
  type SchoolItemInput,
  schoolItems,
  schoolMailSource,
  schoolPortalEntries,
  schoolFeeds,
  schoolState,
  type Tx,
  withUser,
} from "@rift/db";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { fail, ok, type ToolContext, type ToolResult } from "../context.js";
import { riftTool } from "../registry.js";
import { isGroupTurn, ownDescriptor, PRIVATE_ONLY, sha256 } from "./common.js";
import { NOTICE, untrusted } from "./apps/shared.js";

/**
 * The School page for the model (ADR-0024): a summary of a child's page as the asker may see it
 * (parents: every child; a child: only their own), filing items read from a photo or PDF sent in
 * chat, and saving a school calendar link a parent pasted. No app calls; nothing outward.
 */

const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;

/** Which child the model means: by first name, or the only one there is. */
function pickChild(
  children: readonly SchoolChildRow[],
  name: string | undefined,
): { ok: true; child: SchoolChildRow } | { ok: false; error: string } {
  if (children.length === 0)
    return {
      ok: false,
      error:
        "There's no School page this person can open: no children in their family, or they're a child asking about someone else.",
    };
  const self = children.find((c) => c.me);
  if (self) return { ok: true, child: self }; // a child sees only their own page
  if (name === undefined) {
    const only = children.length === 1 ? children[0] : undefined;
    return only
      ? { ok: true, child: only }
      : {
          ok: false,
          error: `Which child? ${children.map((c) => firstName(c.name)).join(", ")}.`,
        };
  }
  const wanted = name.trim().toLowerCase();
  const found = children.filter(
    (c) => c.name.toLowerCase() === wanted || firstName(c.name).toLowerCase() === wanted,
  );
  const one = found.length === 1 ? found[0] : undefined;
  return one
    ? { ok: true, child: one }
    : {
        ok: false,
        error: `No child called "${name}" here. Children: ${children.map((c) => firstName(c.name)).join(", ")}.`,
      };
}

/** The children the user may see; none when they're in no family (checked first: a failed
 * statement would end the transaction). */
async function childrenFor(tx: Tx, ctx: ToolContext): Promise<SchoolChildRow[]> {
  const family = await myFamily(tx);
  return family.some((m) => m.userId === ctx.claims.userId) ? schoolChildren(tx) : [];
}

/** The page link: `PUBLIC_URL/p/school/<first name>` (the member id when two share a name). */
async function pageLink(tx: Tx, ctx: ToolContext, childId: string): Promise<string | null> {
  if (!ctx.portalUrl) return null;
  const family = await myFamily(tx);
  const keys = childKeys(
    family
      .filter((m) => m.role === "child" || m.role === "child_profile")
      .map((m) => ({ id: m.id, name: m.name })),
  );
  return `${ctx.portalUrl.replace(/\/$/, "")}/p/school/${keys.get(childId) ?? childId}`;
}

export const schoolUrlOf = pageLink;

const childArg = z
  .string()
  .min(1)
  .max(60)
  .describe("The child's first name. Leave out when there is only one, or the user is the child.");

const out = (i: SchoolMerged, timeZone: string, now: Date) => ({
  title: i.title,
  ...(i.subject ? { subject: i.subject } : {}),
  ...(i.dueAt ? { when: dueText(i.dueAt, i.allDay, timeZone, now) } : {}),
  ...(i.status ? { status: i.status } : {}),
  ...(i.grade ? { grade: i.grade } : {}),
  ...(i.signIn ? { parent_signs_in: i.signIn } : {}),
  source: i.sources.map((s) => s.label).join(", "),
  ...(i.stale ? { not_updated: true } : {}),
});

/**
 * Whether to offer a fresh portal read (live run 2, scenario 3): only with a saved login whose
 * last good read is missing or older than the page's refresh window, and a browser worker to run
 * it. Otherwise the model answers from what the page has.
 */
function portalRead(
  p: { needsCheck: boolean; lastReadOkAt: Date | null },
  ctx: ToolContext,
): "offer" | "not_needed" | "needs_login_check" | "unavailable" {
  if (!ctx.browserReads) return "unavailable";
  if (p.needsCheck) return "needs_login_check";
  const fresh = p.lastReadOkAt && ctx.now.getTime() - p.lastReadOkAt.getTime() <= SCHOOL_STALE_MS;
  return fresh ? "not_needed" : "offer";
}

export const schoolSummary = riftTool({
  name: "school_summary",
  description:
    "A child's School page: due this week, late work, tests, forms to sign, grades and school announcements, each with its source; where the page gets them (calendar links, school mail, portal logins and their last read); and the page link. Call it first for 'How is <child> doing?', 'any homework?', 'what's due tomorrow?', tests, forms, and answer from it: say what it knows. A portal with read \"offer\" has a saved login and old or no data: offer a fresh read. Never tell them to add a login listed here. A child gets only their own page. Answer briefly and include the link.",
  input: z.strictObject({ child: childArg.optional() }),
  policy: untrusted("apps.read"),
  async run(ctx, args) {
    if (isGroupTurn(ctx)) return fail(PRIVATE_ONLY);
    return withUser(ctx.db, ctx.claims.userId, async (tx) => {
      const picked = pickChild(await childrenFor(tx, ctx), args.child);
      if (!picked.ok) return fail(picked.error);
      const child = picked.child;
      const rows = await schoolItems(tx, child.memberId);
      const state = await schoolState(tx);
      const feeds = await schoolFeeds(tx, child.memberId);
      const stale =
        !state.refreshedAt || ctx.now.getTime() - state.refreshedAt.getTime() > SCHOOL_STALE_MS;
      if (stale) await requestSchoolRefresh(tx);
      // Portal reads (ADR-0025) join at read time; "needs a login check" keeps the last read.
      const portal = await schoolPortalEntries(tx, child.memberId);
      const merged = mergeSchoolItems(
        [
          ...rows.map((r): SchoolEntry => ({ ...r, childMemberId: child.memberId })),
          ...portal.entries,
        ],
        ctx.timeZone,
      );
      const s = schoolSections(merged, ctx.now, ctx.timeZone);
      const list = (xs: SchoolMerged[]) => xs.map((i) => out(i, ctx.timeZone, ctx.now));
      const failing = feeds.filter(
        (f) => f.lastErrorAt && (!f.lastOkAt || f.lastErrorAt > f.lastOkAt),
      );
      return ok({
        notice: NOTICE,
        child: firstName(child.name),
        page: await pageLink(tx, ctx, child.memberId),
        updated: agoText(state.refreshedAt, ctx.now),
        ...(stale ? { refreshing: true } : {}),
        ...(failing.length > 0 ? { not_updated: failing.map((f) => `${f.host} calendar`) } : {}),
        sources: {
          calendar_links: feeds.map((f) => ({
            from: f.host,
            last_read: f.lastOkAt ? agoText(f.lastOkAt, ctx.now) : null,
          })),
          school_mail_items: rows.filter((r) => r.sourceKind === "mail").length,
          chat_items: rows.filter((r) => r.sourceKind === "chat").length,
        },
        ...(portal.portals.length > 0
          ? {
              portals: portal.portals.map((p) => ({
                label: p.label,
                login_saved: true,
                needs_login_check: p.needsCheck,
                last_read: p.lastReadOkAt ? agoText(p.lastReadOkAt, ctx.now) : null,
                // Code decides when a read is worth offering; only parents can ask for one.
                ...(child.me ? {} : { read: portalRead(p, ctx) }),
              })),
            }
          : {}),
        ...(rows.length === 0 && portal.entries.length === 0
          ? {
              empty:
                portal.portals.length > 0
                  ? "Nothing filed on this page yet from calendar links, school mail or chat, and no portal read has items yet. The portal login is saved."
                  : "Nothing on this page yet. Otie fills it from school calendar links, school emails in a parent's connected Gmail or Outlook, and photos or PDFs sent in chat.",
            }
          : {}),
        due_this_week: list(s.dueThisWeek),
        late: list(s.late),
        tests: list(s.tests),
        forms_to_sign: list(s.forms),
        grades: list(s.grades),
        announcements: list(s.announcements),
      });
    });
  },
});

/** One item the model read, as it reports it (dates in the user's own time zone). */
export const SchoolItemArg = z.strictObject({
  kind: z.enum(SCHOOL_KINDS),
  title: z.string().min(1).max(200),
  subject: z.string().max(80).optional(),
  due: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/)
    .optional()
    .describe("When it's due or happens: YYYY-MM-DD, or YYYY-MM-DDTHH:mm, local time"),
  status: z
    .enum(["due", "late", "done"])
    .optional()
    .describe("Only if the source says so (e.g. 'missing' work is late)"),
  grade: z.string().max(40).optional(),
  parent_signs_in: z
    .string()
    .max(60)
    .optional()
    .describe("For a form only a parent can sign: where, e.g. 'Parents Gateway'"),
});
export type SchoolItemArg = z.infer<typeof SchoolItemArg>;

/** Model items → stored items: local dates in the user's zone, ids stable per source. */
export function toInputs(
  sourceKey: string,
  items: readonly SchoolItemArg[],
  timeZone: string,
): SchoolItemInput[] {
  return items.map((i) => {
    const allDay = i.due !== undefined && i.due.length === 10;
    const due = i.due ? toUtc(allDay ? `${i.due}T00:00` : i.due, timeZone) : null;
    return {
      externalId: `${sourceKey}|${sha256(`${i.kind}|${i.title.toLowerCase().trim()}`).slice(0, 16)}`,
      kind: i.kind,
      title: i.title.trim(),
      subject: i.subject ?? null,
      dueAt: due,
      allDay,
      status: i.status ?? (i.kind === "assignment" || i.kind === "form" ? "due" : null),
      grade: i.grade ?? null,
      signIn: i.parent_signs_in ?? null,
    };
  });
}

const notAllowed = (error: unknown, message: string): ToolResult => {
  if (error instanceof FamilyError) return fail(message);
  throw error;
};

const dayMonth = (d: Date, timeZone: string) =>
  new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone }).format(d);

export const schoolFileItems = riftTool({
  name: "school_file_items",
  description:
    "File school items you read from a photo or PDF sent in this chat (a worksheet, a circular, a Parents Gateway notice, a timetable) onto a child's School page, with that message as the source. Only what the file actually says. A child can file only for themself.",
  input: z.strictObject({
    child: childArg.optional(),
    items: z.array(SchoolItemArg).min(1).max(20),
  }),
  policy: ownDescriptor("note.write"),
  async run(ctx, args) {
    if (isGroupTurn(ctx) || ctx.claims.run.kind !== "interactive") return fail(PRIVATE_ONLY);
    const ids = ctx.triggers.map((t) => t.id);
    if (ids.length === 0) return fail("Use this only for a photo or PDF sent in this chat.");
    return withUser(ctx.db, ctx.claims.userId, async (tx) => {
      const m = schema.messages;
      const rows = await tx
        .select({ id: m.id, media: m.media, sentAt: m.sentAt })
        .from(m)
        .where(and(inArray(m.id, ids), eq(m.conversationId, ctx.claims.conversationId)));
      const withFile = rows
        .map((r) => ({
          ...r,
          file: (Array.isArray(r.media) ? (r.media as Array<Record<string, unknown>>) : []).find(
            (a) => a["state"] === "saved" && a["kind"] !== "audio",
          ),
        }))
        .filter((r) => r.file)
        .toSorted((a, b) => b.sentAt.getTime() - a.sentAt.getTime());
      const source = withFile[0];
      if (!source)
        return fail(
          "There's no photo or PDF in this message to file from. Ask them to send it, or use a calendar link.",
        );
      const picked = pickChild(await childrenFor(tx, ctx), args.child);
      if (!picked.ok) return fail(picked.error);
      const what = source.file?.["kind"] === "image" ? "Photo" : "File";
      try {
        const changed = await fileSchoolItems(tx, {
          childMemberId: picked.child.memberId,
          sourceKind: "chat",
          sourceId: source.id,
          label: `${what} sent to Otie, ${dayMonth(source.sentAt, ctx.timeZone)}`,
          link: null,
          items: toInputs(source.id, args.items, ctx.timeZone),
        });
        return ok({
          filed: args.items.length,
          changed,
          child: firstName(picked.child.name),
          page: await pageLink(tx, ctx, picked.child.memberId),
        });
      } catch (error) {
        return notAllowed(error, "Only a parent can file items for another child.");
      }
    });
  },
});

/**
 * The only tool of a school mail run (ADR-0024): the items read in one email, for one child, by
 * the refs the run's prompt gave ("m2", "c1"). The email must be one this run is reading.
 */
export const schoolMailItems = riftTool({
  name: "school_mail_items",
  description:
    "School mail runs only: file the school items one email contains for one child (call once per email and child that has items).",
  input: z.strictObject({
    mail: z
      .string()
      .regex(/^m\d{1,2}$/)
      .describe("The email's ref, e.g. m1"),
    child: z
      .string()
      .regex(/^c\d{1,2}$/)
      .describe("The child's ref, e.g. c1"),
    items: z.array(SchoolItemArg).min(1).max(20),
  }),
  policy: ownDescriptor("note.write"),
  async run(ctx, args) {
    if (ctx.claims.run.kind !== "school_mail") return fail("Only for school mail runs.");
    return withUser(ctx.db, ctx.claims.userId, async (tx) => {
      const source = await schoolMailSource(tx, ctx.claims.turnId, args.mail);
      if (!source) return fail(`No email ${args.mail} in this run.`);
      const kids = await schoolChildren(tx);
      const child = kids[Number(args.child.slice(1)) - 1];
      if (!child) return fail(`No child ${args.child}. Use the refs from the list.`);
      const changed = await fileSchoolItems(tx, {
        childMemberId: child.memberId,
        sourceKind: "mail",
        sourceId: source.id,
        label: source.label,
        link: source.link,
        items: toInputs(source.id, args.items, ctx.timeZone),
      });
      return ok({ filed: args.items.length, changed });
    });
  },
});

export const schoolCalendarLink = riftTool({
  name: "school_calendar_link",
  description:
    "Save a school calendar link (https:// or webcal://, from ManageBac, Toddle, Canvas, Brightspace, Blackboard or the school) that the user pasted in this message, for one child: Otie then reads it every day, no password. Parents only. Ask which child first if there is more than one, and call only after they've said. Never repeat the link back.",
  input: z.strictObject({ child: childArg.optional() }),
  policy: ownDescriptor("note.write"),
  async run(ctx, args) {
    if (isGroupTurn(ctx) || ctx.claims.run.kind !== "interactive") return fail(PRIVATE_ONLY);
    const keys = ctx.schoolFeedKeys;
    if (!keys)
      return fail("Calendar links aren't available yet. Tell the user Otie can't read them yet.");
    // The link comes from the user's own message (never a forward, never from the model), so a
    // pasted email or a group can't point Otie at a URL.
    const urls = ctx.triggers.filter((t) => t.fromUser).flatMap((t) => findFeedUrls(t.text));
    const raw = urls[0];
    if (!raw)
      return fail(
        "There's no calendar link in their own message (it must start https:// or webcal://, and be sent by them, not forwarded). Ask them to paste it.",
      );
    const url = normaliseFeedUrl(raw);
    if (!url.ok)
      return fail("That link can't be used. Ask for the https:// or webcal:// calendar link.");
    return withUser(ctx.db, ctx.claims.userId, async (tx) => {
      const picked = pickChild(await childrenFor(tx, ctx), args.child);
      if (!picked.ok) return fail(picked.error);
      const child = picked.child;
      if (child.me) return fail("Only a parent can add a school calendar link.");
      const [me] = await tx
        .select({ householdId: schema.householdMembers.householdId })
        .from(schema.householdMembers)
        .where(eq(schema.householdMembers.userId, ctx.claims.userId));
      if (!me) return fail("They're not in a family on Otie yet.");
      const id = uuidv7();
      try {
        const envelope = await sealSchoolFeedUrl(
          keys,
          { id, householdId: me.householdId, childMemberId: child.memberId },
          url.url,
        );
        const r = await addSchoolFeed(tx, {
          id,
          childMemberId: child.memberId,
          envelope,
          urlHash: schoolFeedUrlHash(me.householdId, url.url),
          host: url.host,
        });
        if (r === "too_many")
          return fail(
            "That child already has 5 calendar links. Remove one in Family settings first.",
          );
        return ok({
          saved: r === "added",
          already_saved: r === "exists",
          child: firstName(child.name),
          from: url.host,
          note: "Otie reads it every day and within a minute now. Tell them it's saved; never repeat the link.",
          page: await pageLink(tx, ctx, child.memberId),
        });
      } catch (error) {
        return notAllowed(error, "Only a parent can add a school calendar link.");
      }
    });
  },
});
