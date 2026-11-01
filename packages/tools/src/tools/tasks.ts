import { ALERT_AREAS, ALERT_CURRENCIES, alertDueOk, alertTitle, localDate } from "@rift/core";
import {
  addFamilyTask,
  type DutyArea,
  familyDuties,
  type FamilyMemberRow,
  type FamilyTask,
  familyTasks,
  fileMailAlert,
  mailAlertsOn,
  myFamily,
  setFamilyDuty,
  setFamilyTaskDone,
  setMailAlerts,
  withUser,
} from "@rift/db";
import { z } from "zod";
import { fail, ok, type ToolContext } from "../context.js";
import { MAIL_ALERT_TOOL, riftTool } from "../registry.js";
import { NOTICE, untrusted } from "./apps/shared.js";
import { isGroupTurn, ownDescriptor, PRIVATE_ONLY, sameThing } from "./common.js";
import { firstName } from "./week.js";

/**
 * Mail alerts and family tasks (ADR-0034). `mail_alert` is the one tool of a mail alert run: the
 * model reports an email that needs someone in typed slots only (ADR-0010 §3), and code decides
 * whose task it is and renders the message. The rest are chat tools: tasks added, shown and ticked,
 * who handles what, and the person's own on/off switch for alerts.
 */
const YMD = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const DUTY_AREAS = ["bills", "school", "health", "travel", "home"] as const;

const AREA_HELP =
  "bills: bills, payments, renewals, tax, insurance, fines; school; health: appointments, prescriptions; travel: flights, hotels, bookings, visas; home: deliveries, repairs, the building, utilities visits; work: the person's job; other: anything else";

export const mailAlert = riftTool({
  name: MAIL_ALERT_TOOL,
  description:
    "Mail alert runs only: report one email that needs someone to act (pay, reply, sign, book, attend, prepare, renew, check a security alert). Once per such email; emails that need nothing get no call.",
  input: z.strictObject({
    mail: z
      .string()
      .regex(/^m\d{1,2}$/)
      .describe("The email's ref, e.g. m1"),
    area: z.enum(ALERT_AREAS).describe(AREA_HELP),
    title: z
      .string()
      .min(3)
      .max(60)
      .describe(
        "What to do, 60 characters at most, plain words: e.g. 'Pay SP Group electricity bill'. No links, email addresses, phone numbers or formatting.",
      ),
    due: YMD.optional().describe("When it's due or happens, YYYY-MM-DD, if the email says"),
    amount: z.number().positive().max(10_000_000).optional().describe("The amount, if any"),
    currency: z.enum(ALERT_CURRENCIES).optional().describe("The amount's currency"),
  }),
  policy: ownDescriptor("note.write"),
  async run(ctx, args) {
    if (ctx.claims.run.kind !== "mail_alerts") return fail("Only for mail alert runs.");
    // Typed slots (ADR-0010 §3): only these, checked here, ever reach anyone.
    const title = alertTitle(args.title);
    if (!title)
      return fail(
        "The title must be 3–60 characters of plain words: no links, email addresses, phone numbers or formatting. Call again with a shorter, plain title.",
      );
    if (args.due && !alertDueOk(args.due, localDate(ctx.now, ctx.timeZone)))
      return fail("That due date isn't a real date within a year. Leave it out if unsure.");
    if (args.amount !== undefined && !args.currency)
      return fail("Give the amount's currency too, or leave the amount out.");
    return withUser(ctx.db, ctx.claims.userId, async (tx) => {
      const r = await fileMailAlert(tx, ctx.claims.turnId, args.mail, {
        area: args.area,
        title,
        due: args.due ?? null,
        amount: args.amount ?? null,
        currency: args.amount === undefined ? null : (args.currency ?? null),
      });
      if (r.outcome === "filed") return ok({ filed: true });
      if (r.outcome === "exists") return ok({ filed: false, note: "Already reported." });
      if (r.outcome === "limit")
        return ok({ filed: false, note: "Today's limit of alerts is reached. Stop." });
      return fail(`No email ${args.mail} in this run.`);
    });
  },
});

/** A family member by first or full name, adults only when `adults`. */
function pickMember(
  family: readonly FamilyMemberRow[],
  name: string,
  adults = false,
): { ok: true; member: FamilyMemberRow } | { ok: false; error: string } {
  const w = name.trim().toLowerCase();
  const pool = family.filter(
    (m) => m.userId && (!adults || m.role === "admin" || m.role === "co_admin"),
  );
  const found = pool.filter(
    (m) => m.name.toLowerCase() === w || firstName(m.name).toLowerCase() === w,
  );
  if (found.length === 1 && found[0]) return { ok: true, member: found[0] };
  const names = pool.map((m) => firstName(m.name)).join(", ");
  return {
    ok: false,
    error:
      found.length > 1
        ? `More than one "${name}" in the family. Use the full name.`
        : `No ${adults ? "parent" : "one"} called "${name}" in the family on Otie (${names || "nobody yet"}).`,
  };
}

const chatOnly = (ctx: ToolContext) => isGroupTurn(ctx);

export const taskAdd = riftTool({
  name: "task_add",
  description:
    "Add a task to the family's task list (a bill to pay, a form to sign, something to book), optionally for someone in the family and with a due date. private: true keeps it to the user only.",
  input: z.strictObject({
    title: z.string().min(1).max(120),
    due: YMD.optional().describe("YYYY-MM-DD"),
    for: z.string().min(1).max(60).optional().describe("Who it's for: a family member's name"),
    private: z.boolean().optional().describe("Only the user sees it"),
    area: z.enum(ALERT_AREAS).optional(),
  }),
  policy: ownDescriptor("list.write"),
  async run(ctx, args) {
    if (chatOnly(ctx)) return fail(PRIVATE_ONLY);
    return withUser(ctx.db, ctx.claims.userId, async (tx) => {
      let assignee: string | null = null;
      if (args.for && !args.private) {
        const picked = pickMember(await myFamily(tx), args.for);
        if (!picked.ok) return fail(picked.error);
        assignee = picked.member.userId;
      }
      const id = await addFamilyTask(tx, {
        title: args.title,
        due: args.due ?? null,
        assigneeId: assignee,
        private: args.private ?? false,
        area: args.area ?? null,
      });
      if (!id) return fail("They're not in a family on Otie yet, so there's no family task list.");
      return ok({ added: args.title, id });
    });
  },
});

const view = (t: FamilyTask) => ({
  id: t.id,
  title: t.title,
  ...(t.dueOn ? { due: t.dueOn } : {}),
  ...(t.amount && t.currency ? { amount: `${t.currency} ${t.amount}` } : {}),
  ...(t.assigneeName ? { for: firstName(t.assigneeName) } : {}),
  ...(t.source === "mail" && t.addedByName
    ? { from: `${firstName(t.addedByName)}'s mail` }
    : t.addedByName
      ? { added_by: firstName(t.addedByName) }
      : {}),
  ...(t.private ? { private: true } : {}),
  ...(t.doneAt ? { done: true } : {}),
});

export const tasksShow = riftTool({
  name: "tasks_show",
  description:
    "The family's task list (what the user may see: their own, and the family's if they are a parent), soonest due first, with who handles what. Titles from mail were written by Otie from an email.",
  input: z.strictObject({
    include_done: z.boolean().optional().describe("Also tasks done in the last 7 days"),
  }),
  // Titles filed from mail came from outside content (typed and checked, but still the email's).
  policy: untrusted("memory.read"),
  async run(ctx, args) {
    if (chatOnly(ctx)) return fail(PRIVATE_ONLY);
    return withUser(ctx.db, ctx.claims.userId, async (tx) => {
      const tasks = await familyTasks(tx, args.include_done ?? false);
      const duties = await familyDuties(tx);
      return ok({
        notice: NOTICE,
        tasks: tasks.map(view),
        who_handles: Object.fromEntries(duties.map((d) => [d.area, firstName(d.name)])),
        mail_alerts: (await mailAlertsOn(tx)) ? "on" : "off",
      });
    });
  },
});

export const taskDone = riftTool({
  name: "task_done",
  description: "Tick a task off the family's task list (or open it again with done: false).",
  input: z.strictObject({
    task: z.string().min(1).max(120).describe("The task's id from tasks_show, or its title"),
    done: z.boolean().optional(),
  }),
  policy: ownDescriptor("list.write"),
  async run(ctx, args) {
    if (chatOnly(ctx)) return fail(PRIVATE_ONLY);
    const done = args.done ?? true;
    return withUser(ctx.db, ctx.claims.userId, async (tx) => {
      const tasks = await familyTasks(tx, !done);
      const pool = tasks.filter((t) => (done ? !t.doneAt : t.doneAt));
      const byId = pool.find((t) => t.id === args.task);
      const matches = byId ? [byId] : pool.filter((t) => sameThing(t.title, args.task));
      if (matches.length !== 1 || !matches[0])
        return fail(
          matches.length > 1
            ? `More than one task matches: ${matches.map((t) => `"${t.title}" (${t.id})`).join(", ")}. Use the id.`
            : `No ${done ? "open" : "done"} task matches "${args.task}". Use tasks_show.`,
        );
      const t = matches[0];
      if (!(await setFamilyTaskDone(tx, t.id, done)))
        return fail("That task isn't theirs to change.");
      return ok({ task: t.title, done });
    });
  },
});

export const familyDutySet = riftTool({
  name: "family_duty_set",
  description:
    "Parents only: say who in the family handles an area (bills, school, health, travel, home), so Otie's mail alerts and tasks about it go to them. person: null for nobody. Only when a parent asks in their own chat.",
  input: z.strictObject({
    area: z.enum(DUTY_AREAS),
    person: z.string().min(1).max(60).nullable().describe("A parent's name, or null for nobody"),
  }),
  policy: ownDescriptor("list.write"),
  async run(ctx, args) {
    if (chatOnly(ctx) || ctx.claims.run.kind !== "interactive") return fail(PRIVATE_ONLY);
    return withUser(ctx.db, ctx.claims.userId, async (tx) => {
      let userId: string | null = null;
      let name: string | null = null;
      if (args.person) {
        const picked = pickMember(await myFamily(tx), args.person, true);
        if (!picked.ok) return fail(picked.error);
        userId = picked.member.userId;
        name = firstName(picked.member.name);
      }
      const r = await setFamilyDuty(tx, args.area as DutyArea, userId);
      if (r === "not_allowed") return fail("Only a parent can say who handles what.");
      if (r === "not_adult") return fail("Only a parent can handle an area.");
      return ok({
        area: args.area,
        handled_by: name ?? "nobody",
        note: "Alerts from mailboxes shared with the family as items go to them; mail from a busy-or-free (work) mailbox stays with its owner.",
      });
    });
  },
});

export const mailAlertsSetting = riftTool({
  name: "mail_alerts_setting",
  description:
    "Turn the user's own mail alerts on or off (Otie checks their mailboxes every few minutes and tells whoever handles what needs doing). Only when they ask.",
  input: z.strictObject({ on: z.boolean() }),
  policy: ownDescriptor("memory.write"),
  async run(ctx, args) {
    if (chatOnly(ctx) || ctx.claims.run.kind !== "interactive") return fail(PRIVATE_ONLY);
    return withUser(ctx.db, ctx.claims.userId, async (tx) =>
      (await setMailAlerts(tx, args.on))
        ? ok({ mail_alerts: args.on ? "on" : "off" })
        : fail("They're not in a family on Otie yet."),
    );
  },
});

export const taskTools = [
  mailAlert,
  taskAdd,
  tasksShow,
  taskDone,
  familyDutySet,
  mailAlertsSetting,
];
