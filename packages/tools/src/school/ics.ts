import { toUtc } from "@rift/core";
import ICAL from "ical.js";

/**
 * Reads a school calendar feed (RFC 5545) into plain events inside a window, with ical.js
 * (Mozilla, MPL-2.0, used unmodified). No model and no network here: the fetcher hands the text.
 *
 * Times (RFC 5545 §3.3.5): UTC ("Z") as is; a TZID that is an IANA zone through the platform's own
 * zone data; a TZID only the feed defines (Outlook's "Singapore Standard Time") through the
 * feed's VTIMEZONE; anything else, floating times and all-day dates in the family's zone.
 * Recurrence (RRULE, RDATE, EXDATE, RECURRENCE-ID overrides) is expanded by ical.js, bounded by
 * the window and an iteration cap so an endless rule can't spin.
 */
export interface IcsEvent {
  /** Stable per occurrence: the UID, plus the occurrence's original start for repeats. */
  externalId: string;
  title: string;
  categories: string[];
  start: Date;
  end: Date;
  allDay: boolean;
}

export interface IcsWindow {
  from: Date;
  to: Date;
}

export const ICS_MAX_EVENTS = 500;
const MAX_ITERATIONS = 5_000;

type Time = InstanceType<typeof ICAL.Time>;
type Component = InstanceType<typeof ICAL.Component>;
type Event = InstanceType<typeof ICAL.Event>;
type Timezone = InstanceType<typeof ICAL.Timezone>;

const pad = (n: number) => String(n).padStart(2, "0");
const wall = (t: Time) =>
  `${t.year}-${pad(t.month)}-${pad(t.day)}T${pad(t.hour)}:${pad(t.minute)}:${pad(t.second)}`;
const dateOf = (t: Time) => `${t.year}-${pad(t.month)}-${pad(t.day)}`;

const ianaZone = (tzid: string): boolean => {
  try {
    return new Intl.DateTimeFormat("en", { timeZone: tzid }).resolvedOptions().timeZone !== "";
  } catch {
    return false;
  }
};

class Zones {
  private readonly own = new Map<string, Timezone>();

  constructor(
    root: Component,
    private readonly fallback: string,
  ) {
    for (const vtz of root.getAllSubcomponents("vtimezone")) {
      const tzid = vtz.getFirstPropertyValue("tzid");
      if (typeof tzid === "string") this.own.set(tzid, new ICAL.Timezone(vtz));
    }
  }

  /** The instant of an ICAL time, given the TZID its property carried (if any). */
  instant(t: Time, tzid: string | null): Date | null {
    if (t.isDate) return toUtc(`${dateOf(t)}T00:00`, this.fallback);
    if (t.zone?.tzid === "UTC")
      return new Date(Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, t.second));
    if (tzid) {
      const clean = tzid.replace(/^\/+/, "");
      if (ianaZone(clean)) return toUtc(wall(t), clean);
      const own = this.own.get(tzid);
      if (own) {
        const offset = own.utcOffset(t);
        return new Date(
          Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, t.second) - offset * 1000,
        );
      }
    }
    return toUtc(wall(t), this.fallback);
  }
}

const tzidOf = (event: Event, prop: "dtstart" | "dtend"): string | null => {
  const p = event.component.getFirstProperty(prop);
  const v = p?.getParameter("tzid");
  return typeof v === "string" ? v : null;
};

const text = (v: unknown, n: number) =>
  typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, n) : "";

function categoriesOf(event: Event): string[] {
  return event.component
    .getAllProperties("categories")
    .flatMap((p) => p.getValues())
    .flatMap((v) => (typeof v === "string" ? [text(v, 60)] : []))
    .slice(0, 10);
}

/** Parses feed text; throws on text that isn't iCalendar. */
export function parseIcs(source: string, window: IcsWindow, timeZone: string): IcsEvent[] {
  const root = new ICAL.Component(ICAL.parse(source));
  if (root.name !== "vcalendar") throw new Error("not an iCalendar feed");
  const zones = new Zones(root, timeZone);
  const vevents = root.getAllSubcomponents("vevent");
  const exceptions = new Map<string, Event[]>();
  const masters: Event[] = [];
  for (const v of vevents) {
    const e = new ICAL.Event(v);
    if (!e.uid || !e.startDate) continue;
    if (e.isRecurrenceException()) {
      const list = exceptions.get(e.uid) ?? [];
      list.push(e);
      exceptions.set(e.uid, list);
    } else masters.push(e);
  }

  const out: IcsEvent[] = [];
  const push = (e: Event, start: Time, end: Time | null, id: string) => {
    if (out.length >= ICS_MAX_EVENTS) return;
    const s = zones.instant(start, tzidOf(e, "dtstart"));
    if (!s) return;
    const allDay = start.isDate;
    let finish = end ? zones.instant(end, tzidOf(e, "dtend") ?? tzidOf(e, "dtstart")) : null;
    if (!finish || finish < s) finish = allDay ? new Date(s.getTime() + 86_400_000) : s;
    if (s >= window.to || finish < window.from) return;
    if (finish.getTime() === s.getTime() && s < window.from) return;
    const status = e.component.getFirstPropertyValue("status");
    if (typeof status === "string" && status.toUpperCase() === "CANCELLED") return;
    out.push({
      externalId: id.slice(0, 1000),
      title: text(e.summary, 200) || "School event",
      categories: categoriesOf(e),
      start: s,
      end: finish,
      allDay,
    });
  };

  for (const master of masters) {
    for (const exc of exceptions.get(master.uid) ?? []) master.relateException(exc);
    if (!master.isRecurring()) {
      push(master, master.startDate, master.endDate ?? null, master.uid);
      continue;
    }
    const it = master.iterator();
    for (let n = 0; n < MAX_ITERATIONS; n++) {
      const next = it.next();
      if (!next) break;
      const start = zones.instant(next, tzidOf(master, "dtstart"));
      if (start && start >= window.to) break;
      const d = master.getOccurrenceDetails(next);
      push(d.item, d.startDate, d.endDate, `${master.uid}|${wall(d.recurrenceId)}`);
      if (out.length >= ICS_MAX_EVENTS) break;
    }
  }
  // Overrides whose master isn't in the feed still show.
  const known = new Set(masters.map((m) => m.uid));
  for (const [uid, list] of exceptions) {
    if (known.has(uid)) continue;
    for (const e of list) push(e, e.startDate, e.endDate ?? null, `${uid}|${wall(e.recurrenceId)}`);
  }
  return out.toSorted((a, b) => a.start.getTime() - b.start.getTime());
}
