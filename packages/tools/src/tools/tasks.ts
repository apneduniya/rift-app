import { ALERT_AREAS, ALERT_CURRENCIES, alertDueOk, alertTitle, localDate } from "@rift/core";
import {
  addFamilyTask,
  assignFamilyTask,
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
  weekMemberReachable,
  withUser,
} from "@rift/db";
import { z } from "zod";
import { fail, ok, type ToolContext } from "../context.js";
import { MAIL_ALERT_TOOL, type Prepared, riftTool } from "../registry.js";
import { NOTICE, outward, untrusted } from "./apps/shared.js";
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

/** A family member by first or full name; grown-ups only (owner, co-admins, adults) when `adults`. */
function pickMember(
  family: readonly FamilyMemberRow[],
  name: string,
  adults = false,
): { ok: true; member: FamilyMemberRow } | { ok: false; error: string } {
  const w = name.trim().toLowerCase();
  const pool = family.filter(
    (m) =>
      m.userId && (!adults || m.role === "admin" || m.role === "co_admin" || m.role === "adult"),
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
        : `No ${adults ? "grown-up" : "one"} called "${name}" in the family on Otie (${names || "nobody yet"}).`,
  };
}

const chatOnly = (ctx: ToolContext) => isGroupTurn(ctx);

const dueWords = (due: string | null) =>
  due
    ? ` (due ${new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(new Date(`${due}T00:00:00Z`))})`
    : "";

interface AddArgs {
  title: string;
  due: string | null;
  private: boolean;
  area: (typeof ALERT_AREAS)[number] | null;
  /** Someone else in the family it is for: they are told, so the user gets a card first. */
  to: { userId: string; memberId: string; name: string; reachable: boolean } | null;
}

export const taskAdd = riftTool({
  name: "task_add",
  description:
    "Add a task to the family's task list (a bill to pay, a form to sign, something to book), with a due date if they say. for: someone else in the family it's for; they're told in their own chat, after the user says yes on a card. private: true keeps it to the user only.",
  input: z.strictObject({
    title: z.string().min(1).max(120),
    due: YMD.optional().describe("YYYY-MM-DD"),
    for: z.string().min(1).max(60).optional().describe("Who it's for: a family member's name"),
    private: z.boolean().optional().describe("Only the user sees it"),
    area: z.enum(ALERT_AREAS).optional(),
  }),
  async prepare(ctx, args): Promise<Prepared<AddArgs>> {
    if (chatOnly(ctx)) return { ok: false, error: PRIVATE_ONLY };
    const base = {
      title: args.title.trim(),
      due: args.due ?? null,
      private: args.private ?? false,
      area: args.area ?? null,
    };
    if (!args.for || args.private) return { ok: true, args: { ...base, to: null } };
    return withUser(ctx.db, ctx.claims.userId, async (tx) => {
      const picked = pickMember(await myFamily(tx), args.for ?? "");
      if (!picked.ok) return { ok: false, error: picked.error };
      const m = picked.member;
      if (!m.userId || m.userId === ctx.claims.userId)
        return { ok: true, args: { ...base, to: null } };
      return {
        ok: true,
        args: {
          ...base,
          to: {
            userId: m.userId,
            memberId: m.id,
            name: firstName(m.name),
            reachable: await weekMemberReachable(tx, m.id),
          },
        },
      };
    });
  },
  policy: ownDescriptor<AddArgs>("list.write"),
  // A task for someone else tells them: a message from Otie to them, so a card first (ADR-0010).
  stricter: {
    when: (a) => a.to !== null,
    policy: outward<AddArgs>("whatsapp.send", (a) => ({
      recipients: a.to ? [`member:${a.to.memberId}`] : [],
    })),
  },
  facts: (a) => ({ recipientsHaveMessagedRift: a.to?.reachable ?? true }),
  card: (a) =>
    `📋 Add “${a.title}”${dueWords(a.due)} for ${a.to?.name ?? "you"} and tell them in their chat?`,
  async run(ctx, a) {
    return withUser(ctx.db, ctx.claims.userId, async (tx) => {
      const id = await addFamilyTask(tx, {
        title: a.title,
        due: a.due,
        private: a.private,
        area: a.area,
      });
      if (!id) return fail("They're not in a family on Otie yet, so there's no family task list.");
      if (!a.to) return ok({ added: a.title, id });
      const me = (await myFamily(tx)).find((m) => m.userId === ctx.claims.userId);
      const r = await assignFamilyTask(
        tx,
        id,
        a.to.userId,
        `📋 ${me ? firstName(me.name) : "Someone in your family"} gave you a task: ${a.title}${dueWords(a.due)}. Say "done" when it's sorted.`,
      );
      return ok({
        added: a.title,
        id,
        for: a.to.name,
        told: r === "told",
        ...(r === "told"
          ? {}
          : {
              note: `${a.to.name} hasn't messaged Otie yet, so they weren't told. It's on their list.`,
            }),
      });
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
      const found = findTask(
        tasks.filter((t) => (done ? !t.doneAt : t.doneAt)),
        args.task,
      );
      if (!found.ok) return fail(found.error);
      const t = found.task;
      if (!(await setFamilyTaskDone(tx, t.id, done)))
        return fail("That task isn't theirs to change.");
      return ok({ task: t.title, done });
    });
  },
});

/** A task among those the user may see, by id or title. */
function findTask(tasks: readonly FamilyTask[], wanted: string) {
  const byId = tasks.find((t) => t.id === wanted);
  const matches = byId ? [byId] : tasks.filter((t) => sameThing(t.title, wanted));
  if (matches.length === 1 && matches[0]) return { ok: true as const, task: matches[0] };
  return {
    ok: false as const,
    error:
      matches.length > 1
        ? `More than one task matches: ${matches.map((t) => `"${t.title}" (${t.id})`).join(", ")}. Use the id.`
        : `No open task matches "${wanted}". Use tasks_show.`,
  };
}

interface AssignArgs {
  task_id: string;
  title: string;
  due: string | null;
  to_user_id: string;
  to_member_id: string;
  to_name: string;
  /** To the user themself: nobody is messaged. */
  self: boolean;
  reachable: boolean;
}

export const taskAssign = riftTool({
  name: "task_assign",
  description:
    "Give a task on the family's list to someone in the family (or the user themself). They are told in their own chat; the user gets a card to confirm first.",
  input: z.strictObject({
    task: z.string().min(1).max(120).describe("The task's id from tasks_show, or its title"),
    to: z.string().min(1).max(60).describe("A family member's name"),
  }),
  async prepare(ctx, args): Promise<Prepared<AssignArgs>> {
    if (chatOnly(ctx) || ctx.claims.run.kind !== "interactive")
      return { ok: false, error: PRIVATE_ONLY };
    return withUser(ctx.db, ctx.claims.userId, async (tx) => {
      const found = findTask(await familyTasks(tx), args.task);
      if (!found.ok) return { ok: false, error: found.error };
      const picked = pickMember(await myFamily(tx), args.to);
      if (!picked.ok) return { ok: false, error: picked.error };
      const to = picked.member;
      if (!to.userId) return { ok: false, error: "They aren't on Otie." };
      if (found.task.assigneeId === to.userId)
        return { ok: false, error: `It's already ${firstName(to.name)}'s.` };
      const self = to.userId === ctx.claims.userId;
      return {
        ok: true,
        args: {
          task_id: found.task.id,
          title: found.task.title,
          due: found.task.dueOn,
          to_user_id: to.userId,
          to_member_id: to.id,
          to_name: firstName(to.name),
          self,
          reachable: self || (await weekMemberReachable(tx, to.id)),
        },
      };
    });
  },
  policy: ownDescriptor<AssignArgs>("list.write"),
  // Telling someone else is a message from Otie to them: a card first (ADR-0010).
  stricter: {
    when: (a) => !a.self,
    policy: outward<AssignArgs>("whatsapp.send", (a) => ({
      recipients: [`member:${a.to_member_id}`],
    })),
  },
  facts: (a) => ({ recipientsHaveMessagedRift: a.reachable }),
  card: (a) =>
    a.self
      ? `📋 Take “${a.title}”${dueWords(a.due)} yourself?`
      : `📋 Give “${a.title}”${dueWords(a.due)} to ${a.to_name} and tell them in their chat?`,
  async run(ctx, a) {
    return withUser(ctx.db, ctx.claims.userId, async (tx) => {
      const me = (await myFamily(tx)).find((m) => m.userId === ctx.claims.userId);
      const text = a.self
        ? null
        : `📋 ${me ? firstName(me.name) : "Someone in your family"} gave you a task: ${a.title}${dueWords(a.due)}. Say "done" when it's sorted.`;
      const r = await assignFamilyTask(tx, a.task_id, a.to_user_id, text);
      if (r === "told") return ok({ task: a.title, for: a.to_name, told: true });
      if (r === "assigned")
        return ok({
          task: a.title,
          for: a.to_name,
          told: false,
          ...(a.self
            ? {}
            : {
                note: `${a.to_name} hasn't messaged Otie yet, so they weren't told. It's on their list.`,
              }),
        });
      if (r === "not_allowed") return fail("That task is someone else's private task.");
      return fail("That task isn't on the list any more. Use tasks_show.");
    });
  },
});

export const familyDutySet = riftTool({
  name: "family_duty_set",
  description:
    "Parents only: say who in the family handles an area (bills, school, health, travel, home), a parent or an adult, never a child, so Otie's mail alerts and tasks about it go to them. person: null for nobody. Only when a parent asks in their own chat.",
  input: z.strictObject({
    area: z.enum(DUTY_AREAS),
    person: z
      .string()
      .min(1)
      .max(60)
      .nullable()
      .describe("A grown-up's name (a parent or an adult, never a child), or null for nobody"),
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
      if (r === "not_adult")
        return fail("A child can't handle an area; pick a parent or an adult.");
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
  taskAssign,
  familyDutySet,
  mailAlertsSetting,
];
