export { toLocalIso, toUtc } from "@rift/core";

/** "Tue 13 Oct, 7:30 am" in the user's zone, for confirmations. */
export function formatLocal(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(date);
}
