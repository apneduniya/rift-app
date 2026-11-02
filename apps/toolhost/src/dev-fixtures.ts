/**
 * Development only (TOOLHOST_DEV_FAKE_APPS=1): a fictional family's Gmail and Google Calendar, so
 * the profile scan (ADR-0023), Family Week (ADR-0022), School mail (ADR-0024) and the mail and
 * calendar tools have something to read when apps are fake-connected. Everything here is made up:
 * the Lim family (Mei and Daniel, children Aarav, 11, and Mira, 7), example.com addresses, and a
 * fictional school. Dates are relative to now, in Singapore time, so the data never goes stale.
 */

const DAY = 86_400_000;
const SGT = "+08:00";

export interface FixtureMail {
  id: string;
  daysAgo: number;
  hour: number;
  sender: string;
  subject: string;
  body: string;
  /** Instead of `daysAgo`/`hour`: received this many minutes ago (mail alerts, ADR-0034). */
  minutesAgo?: number;
}

const MAILS: readonly FixtureMail[] = [
  {
    id: "m01",
    daysAgo: 1,
    hour: 8,
    sender: "Greenfield Primary School <office@greenfieldps.moe.edu.sg>",
    subject: "P5 Science excursion: consent needed by Friday",
    body: "Dear Parents of 5 Kindness, the P5 cohort will visit the Science Centre (the date is on the school calendar). Please give consent for Aarav Lim by Friday. Pupils should bring a water bottle and wear PE attire.",
  },
  {
    id: "m02",
    daysAgo: 2,
    hour: 19,
    sender: "Parents Gateway <noreply@pg.moe.gov.sg>",
    subject: "Parents Gateway: P1 Mid-Year Parent-Teacher Meeting",
    body: "Greenfield Primary School: Mira Lim (1 Joy). Please book a slot for the parent-teacher meeting; slots run from 2pm to 5pm.",
  },
  {
    id: "m03",
    daysAgo: 3,
    hour: 16,
    sender: "Ms Tan (Form Teacher, 5 Kindness) <tan.huimin@greenfieldps.moe.edu.sg>",
    subject: "Homework for this week: Maths practice paper",
    body: "Hi parents, Aarav's class has a Maths practice paper due next Monday and a Chinese spelling test on Wednesday. Thank you for your support.",
  },
  {
    id: "m04",
    daysAgo: 4,
    hour: 10,
    sender: "AquaKids Swim School <hello@aquakids.example.com>",
    subject: "Mira's swimming lessons: Saturday 9am, Term 4",
    body: "Hi Mei, Mira is booked for Saturday 9:00 to 9:45 at the Bishan pool for Term 4. Please bring goggles and a towel.",
  },
  {
    id: "m05",
    daysAgo: 6,
    hour: 21,
    sender: "Kavitha Rao <kavitha.rao@example.com>",
    subject: "Rohan's birthday party, 3pm",
    body: "Hi! Rohan is turning 11 and we would love Aarav to come to his party at 3pm at our place in Toa Payoh. Let me know if he can make it.",
  },
  {
    id: "m06",
    daysAgo: 8,
    hour: 9,
    sender: "Smile Dental Clinic <appointments@smiledental.example.com>",
    subject: "Reminder: Mira Lim, dental check-up at 4pm",
    body: "This is a reminder of Mira's dental check-up with Dr Wong at 4:00pm, as booked. Reply C to confirm.",
  },
  {
    id: "m07",
    daysAgo: 12,
    hour: 18,
    sender: "Junior Strikers FC <coach@juniorstrikers.example.com>",
    subject: "Training moved to Tuesdays 5pm for Aarav's U12 squad",
    body: "Dear parents, from this week U12 training is on Tuesdays 5:00 to 6:30pm at the Toa Payoh field. Boots and shin guards please.",
  },
  {
    id: "m08",
    daysAgo: 20,
    hour: 12,
    sender: "Greenfield Primary School <office@greenfieldps.moe.edu.sg>",
    subject: "Term 4 newsletter",
    body: "Highlights for Term 4: the P5 Science excursion, the P1 reading week, and the school concert on the last Friday of term.",
  },
  {
    id: "m09",
    daysAgo: 35,
    hour: 11,
    sender: "Little Notes Music <lessons@littlenotes.example.com>",
    subject: "Mira's piano lessons, Wednesdays 6pm",
    body: "Hi Mei, Mira's Grade 1 piano lessons continue every Wednesday at 6pm. The term fees invoice is attached.",
  },
  {
    id: "m10",
    daysAgo: 60,
    hour: 14,
    sender: "Daniel Lim <daniel.lim@example.com>",
    subject: "School holidays: Penang trip in December?",
    body: "Shall we take the kids to Penang for a few days in the December holidays? I can look at flights.",
  },
];

/**
 * Extra fictional mails for a test run (TOOLHOST_DEV_FIXTURE_MAILS: a JSON file of FixtureMail),
 * read on every call so a run can add one (an injection attempt, say) without a restart. A missing
 * or malformed file adds nothing.
 */
export function extraFixtureMails(
  path: string | undefined,
  read: (p: string) => string,
): FixtureMail[] {
  if (!path) return [];
  try {
    const list: unknown = JSON.parse(read(path));
    if (!Array.isArray(list)) return [];
    return list.filter((m): m is FixtureMail => {
      const o = m as Partial<FixtureMail> | null;
      return (
        typeof o === "object" &&
        o !== null &&
        typeof o.id === "string" &&
        typeof o.daysAgo === "number" &&
        typeof o.hour === "number" &&
        typeof o.sender === "string" &&
        typeof o.subject === "string" &&
        typeof o.body === "string"
      );
    });
  } catch {
    return [];
  }
}

function receivedAt(m: FixtureMail, now: Date): Date {
  if (m.minutesAgo !== undefined) return new Date(now.getTime() - m.minutesAgo * 60_000);
  const at = new Date(now.getTime() - m.daysAgo * DAY);
  at.setUTCHours(m.hour - 8, 0, 0, 0);
  return at;
}

/** Gmail through Composio's `GMAIL_FETCH_EMAILS` shape: newest first, within `newer_than:Nd`. */
export function fixtureMail(
  args: Record<string, unknown>,
  now: Date,
  extra: readonly FixtureMail[] = [],
): Record<string, unknown> {
  const query = typeof args["query"] === "string" ? args["query"] : "";
  const days = Number(/newer_than:(\d+)d/.exec(query)?.[1] ?? 90);
  // Mail alerts search by `after:<epoch seconds>` and leave out folders and tabs (ADR-0034).
  const after = Number(/after:(\d+)/.exec(query)?.[1] ?? 0) * 1000;
  // The School page's search names school senders and subjects; anything else reads the inbox.
  const school = /from:moe\.edu\.sg|subject:homework/.test(query);
  const words = school
    ? []
    : query
        .replace(/newer_than:\S+|after:\S+|-category:\S+|-in:\S+/g, " ")
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean);
  const messages = [...extra, ...MAILS]
    .toSorted((a, b) => a.daysAgo - b.daysAgo || b.hour - a.hour)
    .filter((m) => m.daysAgo <= days)
    .filter(
      (m) =>
        !school ||
        /moe\.(edu|gov)\.sg/.test(m.sender) ||
        /newsletter|homework|consent|parents gateway/i.test(m.subject),
    )
    .filter((m) =>
      words.every((w) => `${m.sender} ${m.subject} ${m.body}`.toLowerCase().includes(w)),
    )
    .map((m) => ({ m, at: receivedAt(m, now) }))
    .filter(({ at }) => at.getTime() >= after)
    .map(({ m, at }) => {
      return {
        messageId: `fixture-${m.id}`,
        threadId: `fixture-${m.id}`,
        sender: m.sender,
        subject: m.subject,
        messageTimestamp: at.toISOString(),
        preview: { body: m.body.slice(0, 200), subject: m.subject },
        ...(args["include_payload"] ? { messageText: m.body } : {}),
      };
    });
  return { messages, nextPageToken: null };
}

interface Weekly {
  id: string;
  /** 0 = Sunday, in Singapore time. */
  weekday: number;
  start: string;
  end: string;
  summary: string;
  location?: string;
}

const WEEKLY: readonly Weekly[] = [
  {
    id: "w-football",
    weekday: 2,
    start: "17:00",
    end: "18:30",
    summary: "Aarav: football training (U12)",
    location: "Toa Payoh field",
  },
  {
    id: "w-piano",
    weekday: 3,
    start: "18:00",
    end: "18:45",
    summary: "Mira: piano lesson",
    location: "Little Notes Music",
  },
  {
    id: "w-swim",
    weekday: 6,
    start: "09:00",
    end: "09:45",
    summary: "Mira: swimming",
    location: "Bishan pool",
  },
  { id: "w-standup", weekday: 1, start: "09:30", end: "10:00", summary: "Team stand-up" },
];

/** One-off events, days from today. */
const ONE_OFF: readonly {
  id: string;
  inDays: number;
  start: string;
  end: string;
  summary: string;
  location?: string;
}[] = [
  {
    id: "o-dentist",
    inDays: 2,
    start: "16:00",
    end: "16:45",
    summary: "Mira: dentist check-up",
    location: "Smile Dental Clinic",
  },
  {
    id: "o-party",
    inDays: 4,
    start: "15:00",
    end: "17:30",
    summary: "Aarav: Rohan's birthday party",
    location: "Toa Payoh",
  },
  {
    id: "o-ptm",
    inDays: 6,
    start: "15:30",
    end: "16:00",
    summary: "Mira: parent-teacher meeting",
    location: "Greenfield Primary School",
  },
  {
    id: "o-excursion",
    inDays: 5,
    start: "08:30",
    end: "13:00",
    summary: "Aarav: P5 Science Centre excursion",
  },
  {
    id: "o-past-concert",
    inDays: -30,
    start: "18:00",
    end: "20:00",
    summary: "Greenfield school concert",
  },
];

const sgtDay = (at: number) => new Date(at + 8 * 3_600_000).toISOString().slice(0, 10);

/** Google Calendar through Composio's `GOOGLECALENDAR_EVENTS_LIST` shape, within the window. */
export function fixtureEvents(args: Record<string, unknown>, now: Date): Record<string, unknown> {
  const from = Date.parse(String(args["timeMin"] ?? "")) || now.getTime();
  const to = Date.parse(String(args["timeMax"] ?? "")) || now.getTime() + 7 * DAY;
  const items: Record<string, unknown>[] = [];
  const add = (
    id: string,
    day: string,
    e: { start: string; end: string; summary: string; location?: string },
  ) => {
    const start = `${day}T${e.start}:00${SGT}`;
    const at = Date.parse(start);
    if (at < from || at >= to) return;
    items.push({
      id: `fixture-${id}-${day}`,
      status: "confirmed",
      summary: e.summary,
      ...(e.location ? { location: e.location } : {}),
      start: { dateTime: start },
      end: { dateTime: `${day}T${e.end}:00${SGT}` },
      updated: new Date(now.getTime() - DAY).toISOString(),
    });
  };
  for (let t = from - DAY; t < to + DAY && items.length < 100; t += DAY) {
    const day = sgtDay(t);
    const weekday = new Date(`${day}T12:00:00Z`).getUTCDay();
    for (const w of WEEKLY) if (w.weekday === weekday) add(w.id, day, w);
  }
  for (const o of ONE_OFF) add(o.id, sgtDay(now.getTime() + o.inDays * DAY), o);
  items.sort((a, b) =>
    String((a["start"] as { dateTime: string }).dateTime).localeCompare(
      String((b["start"] as { dateTime: string }).dateTime),
    ),
  );
  return { items: items.slice(0, 100) };
}
