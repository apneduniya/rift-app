/**
 * Short, local times for activity lists: "3:05 pm" today, "Yesterday 3:05 pm", "Tue 20 Oct" this
 * year, else "20 Oct 2025". Always in the person's own time zone (conventions §2 "Time").
 */
export function formatWhen(at: Date, timeZone: string, now: Date = new Date()): string {
  const day = (d: Date) =>
    new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(d);
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  })
    .format(at)
    .replace(/\s?([ap])m$/i, " $1m")
    .toLowerCase();
  if (day(at) === day(now)) return time;
  if (day(at) === day(new Date(now.getTime() - 86_400_000))) return `Yesterday ${time}`;
  const sameYear = day(at).slice(0, 4) === day(now).slice(0, 4);
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    ...(sameYear ? { weekday: "short" } : { year: "numeric" }),
    day: "numeric",
    month: "short",
  })
    .format(at)
    .replace(",", "");
}
