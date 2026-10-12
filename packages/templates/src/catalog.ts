import { type Template, TemplateSchema } from "./template.js";

const REPORT = `When you're done, call routine_report exactly once:
- kind "result" with a document whose sections use the keys listed below, in that order, leaving out empty optional sections;
- kind "nothing_to_report" if there is genuinely nothing worth sending;
- kind "blocked" with one short sentence if you couldn't do it (for example a missing connection).
Write plain text only: no Markdown, no emoji bullets, no links except source URLs. Times in the user's time zone, like "4:00pm" or "Fri 9am". Every item from email or calendar must name its source ("school email, 13 Oct", "family calendar"). Never invent events, people or deadlines. You cannot message anyone: routine_report is your only output.`;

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
  custom,
].map((t) => TemplateSchema.parse(t));

export function template(slug: string): Template | undefined {
  return TEMPLATES.find((t) => t.slug === slug);
}
