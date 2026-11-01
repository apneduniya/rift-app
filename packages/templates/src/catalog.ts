import { type Template, TemplateSchema } from "./template.js";

const REPORT = `When you're done, call routine_report exactly once:
- kind "result" with a document whose sections use the keys listed below, in that order, leaving out empty optional sections;
- kind "nothing_to_report" if there is genuinely nothing worth sending;
- kind "blocked" with one short sentence if you couldn't do it (for example a missing connection).
Write plain text only: no Markdown, no emoji bullets, no links except source URLs. Times in the user's time zone, like "4:00pm" or "Fri 9am". Every item from email or calendar must name its source ("school email, <the date it was sent>", "family calendar"). Never invent events, people or deadlines. You cannot message anyone: routine_report is your only output.`;

const morningBrief: Template = {
  slug: "morning-brief",
  version: 1,
  name: "Morning brief",
  summary: "Today's plan, what changed overnight, and what needs you.",
  trigger: { rrule: "FREQ=DAILY", at: "07:30" },
  sendLateUntil: "10:00",
  quietIfEmpty: false,
  defaultMode: "do_it",
  manifest: {
    capabilities: ["calendar.read", "mail.read", "memory.read", "message.self"],
    recipients: [],
  },
  needs: ["calendar"],
  output: {
    sections: [
      { key: "today", title: "Today", maxItems: 8, required: true },
      { key: "changed", title: "Changed overnight", maxItems: 5 },
      { key: "needs_you", title: "Needs you", maxItems: 5 },
      { key: "do_first", title: "Do first", maxItems: 1 },
    ],
    whatsappMaxLines: 14,
  },
  instructions: `Write the user's morning brief for today.
1. Use calendar_events for today (and anything that changed since yesterday's brief).
2. If mail is connected, use mail_recent for the last 24 hours and pick only what needs the user: school notices, bills, deadlines, replies they owe. Skip newsletters and promotions.
3. Use memory_search for family routines that explain today (who does pickup, regular classes).
4. Use tasks_show for family tasks that are overdue or due in the next 3 days and are for this user or nobody: they go in "needs_you" with the due date.
Sections: "today" (events in time order, with who it's for), "changed" (moved or cancelled events, new deadlines), "needs_you" (things to do or answer, with the deadline), "do_first" (the single most important thing, one item). If the day is empty, say so in one line in "today".
${REPORT}`,
};

const familyWeekAhead: Template = {
  slug: "family-week-ahead",
  version: 1,
  name: "Family week ahead",
  summary: "Sunday evening look at the week: who's where, what's due, what to prepare.",
  trigger: { rrule: "FREQ=WEEKLY;BYDAY=SU", at: "19:00" },
  quietIfEmpty: false,
  defaultMode: "do_it",
  manifest: {
    capabilities: ["calendar.read", "mail.read", "memory.read", "message.self"],
    recipients: [],
  },
  needs: ["calendar"],
  output: {
    sections: [
      { key: "by_day", title: "By day", maxItems: 12, required: true },
      { key: "prepare", title: "To prepare", maxItems: 5 },
      { key: "due", title: "Due this week", maxItems: 5 },
    ],
    whatsappMaxLines: 18,
  },
  instructions: `Write the family's week ahead, Monday to Sunday.
1. Use calendar_events for the next 7 days.
2. If mail is connected, use mail_recent for the last 7 days to find school notices, forms and payments due this week.
3. Use memory_search for regular routines (classes, pickups) and who usually handles them.
Sections: "by_day" (one item per notable event, "when" like "Mon 4pm", who it's for), "prepare" (things to buy, pack or sign before a day), "due" (deadlines this week).
${REPORT}`,
};

const weeklyReview: Template = {
  slug: "weekly-review",
  version: 1,
  name: "Weekly review",
  summary: "Friday wrap-up: what got done, what's still open, what's coming.",
  trigger: { rrule: "FREQ=WEEKLY;BYDAY=FR", at: "18:00" },
  quietIfEmpty: false,
  defaultMode: "do_it",
  manifest: { capabilities: ["calendar.read", "memory.read", "message.self"], recipients: [] },
  needs: [],
  output: {
    sections: [
      { key: "done", title: "Done this week", maxItems: 6 },
      { key: "open", title: "Still open", maxItems: 6, required: true },
      { key: "next_week", title: "Next week", maxItems: 5 },
    ],
    whatsappMaxLines: 16,
  },
  instructions: `Write a short review of the user's week.
1. Use reminder_list and list_show to see what's still open, and memory_search for this week's plans.
2. If calendar is connected, use calendar_events for next week's highlights.
Sections: "done" (things finished or ticked off), "open" (reminders and list items still open), "next_week" (the main events coming up).
${REPORT}`,
};

/**
 * The daily summary (MVP scope Part 1 "Sends one summary at 6pm", Flow A step 9): one per person
 * with their own chat, on by default, at their chosen time (6pm), kept in step with their
 * settings by the worker. Silent when there is nothing worth saying.
 */
const dailySummary: Template = {
  slug: "daily-summary",
  version: 1,
  name: "Daily summary",
  summary: "One message in the evening: what's tomorrow, what needs you, what Otie did today.",
  trigger: { rrule: "FREQ=DAILY", at: "18:00" },
  quietIfEmpty: true,
  defaultMode: "just_tell_me",
  manifest: {
    capabilities: ["calendar.read", "mail.read", "memory.read", "message.self"],
    recipients: [],
  },
  needs: [],
  managed: true,
  output: {
    sections: [
      { key: "needs_you", title: "Needs you", maxItems: 5 },
      { key: "tomorrow", title: "Tomorrow", maxItems: 6 },
      { key: "today", title: "Today", maxItems: 4 },
    ],
    whatsappMaxLines: 12,
  },
  instructions: `Write this person's evening summary: one short message about their own day and tomorrow.
1. If calendar is connected, use calendar_events for the rest of today and all of tomorrow.
2. If mail is connected, use mail_recent for today and pick only what needs this person: replies they owe, forms, payments, deadlines in the next few days. Skip newsletters and promotions.
3. Use reminder_list and memory_search for what's due tomorrow and who usually handles it.
4. Use tasks_show for family tasks for this person (or nobody) that are overdue or due tomorrow.
Sections: "needs_you" (things to do or answer, with the deadline), "tomorrow" (events in time order, with who it's for), "today" (only things that changed today or that Otie did for them). Leave out anything that doesn't concern this person.
If nothing needs them and tomorrow has nothing worth a heads-up, report "nothing_to_report": no message is better than an empty one.
A missing mail or calendar connection is not a reason to report "blocked": use what is connected (reminders, memory), and report "nothing_to_report" if that leaves nothing.
${REPORT}`,
};

/*
 * The profile step's suggestions (MVP scope Flow A step 5, ADR-0023). v1 templates only read and
 * report to the person, so these say what they find and leave the doing to the person (or to a
 * chat where Otie asks first). Adding to the family calendar by itself, trip pages and the school
 * portals come in Phase 2; the summaries say so.
 */
const schoolMail: Template = {
  slug: "school-mail-calendar",
  version: 1,
  name: "School mail to the family calendar",
  summary:
    "Each evening, the dates in today's school mail, ready to add to the family calendar. For now Otie lists them; you add them.",
  trigger: { rrule: "FREQ=DAILY", at: "19:00" },
  quietIfEmpty: true,
  defaultMode: "just_tell_me",
  manifest: {
    capabilities: ["mail.read", "calendar.read", "memory.read", "message.self"],
    recipients: [],
  },
  needs: ["mail"],
  output: {
    sections: [{ key: "dates", title: "Dates from school mail", maxItems: 8, required: true }],
    whatsappMaxLines: 12,
  },
  instructions: `Find dates in today's school mail that belong on the family calendar.
1. Use mail_recent for the last 24 hours with search words like school, class, teacher, PTM, exam, excursion, CCA.
2. Use calendar_events for the dates you found, and leave out anything already on a calendar.
3. Use memory_search for the children's names and schools, so each date says who it's for.
Section "dates": one item per date, with "when" (like "Tue 3 Nov, 2pm"), who it's for and the source ("school email, <the date it was sent>"). Say in the detail that the person can reply "add it" to put it on the calendar.
If there are no new school dates, report "nothing_to_report".
${REPORT}`,
};

const billsDue: Template = {
  slug: "bills-due",
  version: 1,
  name: "Bills due in 3 days",
  summary: "A heads-up each morning for bills and payments in your mail due within 3 days.",
  trigger: { rrule: "FREQ=DAILY", at: "09:00" },
  quietIfEmpty: true,
  defaultMode: "just_tell_me",
  manifest: { capabilities: ["mail.read", "memory.read", "message.self"], recipients: [] },
  needs: ["mail"],
  output: {
    sections: [{ key: "due", title: "Due soon", maxItems: 6, required: true }],
    whatsappMaxLines: 10,
  },
  instructions: `Find bills and payments due in the next 3 days.
1. Use mail_recent for the last 7 days with search words like bill, invoice, payment due, statement, renewal, fees.
2. Keep only those with a due date from today to 3 days ahead that aren't marked paid.
Section "due": one item per bill, with the payee, the due date as "when" and the source ("bank email, <the date it was sent>"). Never include card or account numbers. Amounts only as the email states them.
If nothing is due in 3 days, report "nothing_to_report".
${REPORT}`,
};

/**
 * Version 2 (ADR-0029): files bookings onto the Trip page with `trip_save`, so it needs `do_it`
 * and `note.write`. Routines made from version 1 keep their stored mode and manifest (consent the
 * person gave): their `trip_save` is set aside as needs-OK and they report as before.
 */
const tripFromBooking: Template = {
  slug: "trip-page",
  version: 2,
  name: "Trip page from booking mail",
  summary:
    "When a flight or hotel booking arrives, Otie adds it to the family's Trip page and tells you in one line.",
  trigger: { rrule: "FREQ=DAILY", at: "20:00" },
  quietIfEmpty: true,
  defaultMode: "do_it",
  manifest: {
    capabilities: ["mail.read", "calendar.read", "memory.read", "note.write", "message.self"],
    recipients: [],
  },
  needs: ["mail"],
  output: {
    sections: [
      { key: "trip", title: "Trip", maxItems: 6, required: true },
      { key: "to_do", title: "To do before you go", maxItems: 4 },
    ],
    whatsappMaxLines: 12,
  },
  instructions: `Look for new travel bookings and put them on the family's Trip page.
1. Use mail_recent for the last 24 hours with search words like booking, confirmation, itinerary, flight, hotel, e-ticket.
2. If you find one, call trip_summary to see the family's trips, then trip_save: the existing trip it belongs to (by dates and place), or a new one with a short title (the place) and the dates. Add each booking as an item: flights (airline, flight number, times), stay (name, check-in and out), the reference, the price and free cancellation date if the mail says. Status booked only when the mail confirms it. Only what the mail says; never card, passport or ID numbers, never passwords.
3. Use calendar_events for the trip dates to see what else is on.
Section "trip": what you added, one line each, and the Trip page link trip_save returned (its source). Section "to_do": things the booking asks for (check-in opens, passport validity, visa). Each item names its source ("SQ email, <the date it was sent>"). Otie can't book or pay: never offer to.
If there's no new booking, report "nothing_to_report".
${REPORT}`,
};

const homeworkCheck: Template = {
  slug: "homework-check",
  version: 1,
  name: "Homework check",
  summary:
    "After school, homework and deadlines from school mail. Reading the school portals themselves comes later.",
  trigger: { rrule: "FREQ=DAILY", at: "17:00" },
  quietIfEmpty: true,
  defaultMode: "just_tell_me",
  manifest: { capabilities: ["mail.read", "memory.read", "message.self"], recipients: [] },
  needs: ["mail"],
  output: {
    sections: [{ key: "homework", title: "Homework and deadlines", maxItems: 8, required: true }],
    whatsappMaxLines: 12,
  },
  instructions: `Find homework and school deadlines for the children.
1. Use mail_recent for the last 3 days with search words like homework, assignment, due, SLS, Classroom, worksheet, test.
2. Use memory_search for the children's names, levels and schools.
Section "homework": one item per task, with the child, the subject, "when" it's due and the source ("SLS notification, <the date it was sent>"). Only what the mail says; you can't open the school portals yet.
If there's nothing new, report "nothing_to_report".
${REPORT}`,
};

const custom: Template = {
  slug: "custom",
  version: 1,
  name: "Routine",
  summary: "A routine the user described in their own words.",
  trigger: { rrule: "FREQ=DAILY", at: "08:00" },
  quietIfEmpty: true,
  defaultMode: "just_tell_me",
  manifest: {
    capabilities: ["calendar.read", "mail.read", "memory.read", "message.self"],
    recipients: [],
  },
  needs: [],
  output: {
    sections: [{ key: "main", title: "Update", maxItems: 10, required: true }],
    whatsappMaxLines: 14,
  },
  instructions: `Do what the user asked for in this routine's instructions (below), using only reading tools. Put the result in the "main" section. If there's nothing worth telling them, report "nothing_to_report".
${REPORT}`,
};

export const TEMPLATES: readonly Template[] = [
  morningBrief,
  familyWeekAhead,
  weeklyReview,
  dailySummary,
  schoolMail,
  billsDue,
  tripFromBooking,
  homeworkCheck,
  custom,
].map((t) => TemplateSchema.parse(t));

/** Templates the agent and the Automations page may offer (not the managed daily summary). */
export const SUGGESTED: readonly Template[] = TEMPLATES.filter((t) => !t.managed);

/**
 * Added to the daily summary's instructions after the person replied "less" (Flow A step 9):
 * fewer lines, only what needs them, and nothing at all on a quiet day.
 */
export const LESS_SUMMARY = `The person asked for less. Use only "needs_you" and at most 2 items of "tomorrow" that need preparing. If nothing needs them, report "nothing_to_report".`;

/**
 * What the profile step suggests, in order (MVP scope Flow A step 5): the first three on by
 * default, the 6pm summary as the person's setting says (on by default for parents), homework
 * check off until the school portals can be read.
 */
export const PROFILE_SUGGESTIONS: ReadonlyArray<{ slug: string; on: boolean | "setting" }> = [
  { slug: "school-mail-calendar", on: true },
  { slug: "bills-due", on: true },
  { slug: "trip-page", on: true },
  { slug: "daily-summary", on: "setting" },
  { slug: "homework-check", on: false },
];

export function template(slug: string): Template | undefined {
  return TEMPLATES.find((t) => t.slug === slug);
}
