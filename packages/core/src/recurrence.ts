/**
 * Next occurrence of a repeating reminder (RFC 5545 subset: FREQ DAILY/WEEKLY/MONTHLY/YEARLY,
 * INTERVAL, BYDAY for weekly). Computed on the wall clock of the user's zone, so "8pm every
 * Thursday" stays 8pm across DST changes. Null if the rule isn't understood.
 */
const DAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

export function nextOccurrence(
  previous: Date,
  rule: string,
  timeZone: string,
  after: Date,
): Date | null {
  const parts = new Map(rule.split(";").map((p) => p.split("=") as [string, string]));
  const freq = parts.get("FREQ");
  const interval = Math.max(1, Number(parts.get("INTERVAL") ?? 1));
  const byDay = (parts.get("BYDAY") ?? "")
    .split(",")
    .filter(Boolean)
    .map((d) => DAYS.indexOf(d.slice(-2)));
  if (!freq || byDay.some((d) => d < 0)) return null;

  let wall = toWall(previous, timeZone);
  for (let i = 0; i < 1000; i++) {
    if (freq === "DAILY") wall = addDays(wall, interval);
    else if (freq === "WEEKLY") {
      if (byDay.length === 0) wall = addDays(wall, 7 * interval);
      else {
        // Next listed weekday; jump `interval` weeks when wrapping past the end of the week.
        const today = weekday(wall);
        const later = byDay.filter((d) => d > today).toSorted((a, b) => a - b)[0];
        const first = byDay.toSorted((a, b) => a - b)[0] ?? today;
        wall =
          later !== undefined
            ? addDays(wall, later - today)
            : addDays(wall, 7 * interval - today + first);
      }
    } else if (freq === "MONTHLY") wall = { ...wall, month: wall.month + interval };
    else if (freq === "YEARLY") wall = { ...wall, year: wall.year + interval };
    else return null;
    const utc = fromWall(wall, timeZone);
    if (utc.getTime() > after.getTime()) return utc;
  }
  return null;
}

interface Wall {
  year: number;
  month: number; // 0-based, may overflow (normalised by Date.UTC)
  day: number;
  hour: number;
  minute: number;
}

function toWall(d: Date, timeZone: string): Wall {
  const p = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  }).formatToParts(d);
  const get = (t: string) => Number(p.find((x) => x.type === t)?.value ?? 0);
  return {
    year: get("year"),
    month: get("month") - 1,
    day: get("day"),
    hour: get("hour"),
    minute: get("minute"),
  };
}

const addDays = (w: Wall, n: number): Wall => ({ ...w, day: w.day + n });
const weekday = (w: Wall): number => new Date(Date.UTC(w.year, w.month, w.day)).getUTCDay();

/** Wall-clock time in a zone → UTC (one correction pass covers DST edges). */
function fromWall(w: Wall, timeZone: string): Date {
  const asUtc = Date.UTC(w.year, w.month, w.day, w.hour, w.minute);
  const offset = (t: number) => {
    const x = toWall(new Date(t), timeZone);
    return Date.UTC(x.year, x.month, x.day, x.hour, x.minute) - t;
  };
  let utc = asUtc - offset(asUtc);
  utc = asUtc - offset(utc);
  return new Date(utc);
}

/**
 * First run of a schedule at or after `now`: today's local "HH:mm" if it's still ahead and today
 * matches the rule, otherwise the next occurrence. `at` is local wall-clock time in `timeZone`.
 */
export function firstOccurrence(
  rule: string,
  at: string,
  timeZone: string,
  now: Date,
): Date | null {
  const m = /^(\d{2}):(\d{2})$/.exec(at);
  if (!m) return null;
  const today = toWall(now, timeZone);
  const candidate = fromWall({ ...today, hour: Number(m[1]), minute: Number(m[2]) }, timeZone);
  const parts = new Map(rule.split(";").map((p) => p.split("=") as [string, string]));
  const byDay = (parts.get("BYDAY") ?? "")
    .split(",")
    .filter(Boolean)
    .map((d) => DAYS.indexOf(d.slice(-2)));
  const todayOk =
    parts.get("FREQ") !== "WEEKLY" || byDay.length === 0 || byDay.includes(weekday(today));
  if (todayOk && candidate.getTime() > now.getTime()) return candidate;
  // Step from "yesterday at that time" so today's occurrence is never skipped by mistake.
  const dayBefore = new Date(candidate.getTime() - 86_400_000);
  return nextOccurrence(dayBefore, rule, timeZone, now);
}
