/**
 * Converts a wall-clock time in an IANA zone ("2026-10-13T07:30" in Asia/Singapore) to UTC.
 * Accepts full ISO strings with an offset as-is. Null if the input doesn't parse.
 */
export function toUtc(input: string, timeZone: string): Date | null {
  if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(input)) {
    const d = new Date(input);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(input);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map((v) => Number(v ?? 0));
  const asUtc = Date.UTC(y ?? 0, (mo ?? 1) - 1, d ?? 1, h ?? 0, mi ?? 0, s ?? 0);
  // The zone's offset at that instant; one correction pass handles DST edges.
  const offset = (t: number) => zonedAsUtc(t, timeZone) - t;
  let utc = asUtc - offset(asUtc);
  utc = asUtc - offset(utc);
  return new Date(utc);
}

function zonedAsUtc(t: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(t));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour"),
    get("minute"),
    get("second"),
  );
}

/** Wall-clock "YYYY-MM-DDTHH:mm:ss" of an instant in an IANA zone (for apps that take a zone). */
export function toLocalIso(date: Date, timeZone: string): string {
  return new Date(zonedAsUtc(date.getTime(), timeZone)).toISOString().slice(0, 19);
}

/** The calendar date ("YYYY-MM-DD") of an instant in an IANA zone. */
export function localDate(date: Date, timeZone: string): string {
  return toLocalIso(date, timeZone).slice(0, 10);
}

/** "YYYY-MM-DD" plus n days (pure calendar arithmetic, no zone). */
export function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}
