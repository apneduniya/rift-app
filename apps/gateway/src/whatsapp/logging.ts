import type { WhatsAppLogger } from "@rift/channels";

/** WhatsApp ids (`<digits>@s.whatsapp.net`, `@lid`, `@g.us`, …) and long digit runs (numbers). */
const JID =
  /[^\s,;'"()[\]{}]*@(?:s\.whatsapp\.net|c\.us|lid|hosted(?:\.lid)?|g\.us|broadcast|newsletter)\b/g;
const DIGITS = /\+?\d{6,}/g;

/**
 * Removes anything that could be a phone number or a WhatsApp id from a log line. Some Baileys
 * warnings put JIDs in the message text itself (e.g. "Invalid LID-PN mapping: <lid>, <pn>").
 */
export const redact = (text: string): string =>
  text.replace(JID, "<jid>").replace(DIGITS, "<n>").slice(0, 300);

/** Problems worth counting; they show up on `/health` and in the structured log. */
export type BaileysProblem = "decrypt_failure" | "own_lid_session_failure" | "transaction_failure";

const PROBLEMS: ReadonlyArray<[string, BaileysProblem]> = [
  ["failed to decrypt message", "decrypt_failure"],
  ["Failed to create own LID session", "own_lid_session_failure"],
  ["transaction failed, rolling back", "transaction_failure"],
];

/**
 * A fixed cause for an error Baileys attaches to a log object, never its free text: libsignal and
 * Boom messages can carry ids. The categories are the ones Baileys and libsignal actually throw.
 */
export function errorCause(obj: unknown): string {
  if (typeof obj !== "object" || obj === null) return "unknown";
  const record = obj as Record<string, unknown>;
  const err = record["err"] ?? record["error"];
  if (typeof err !== "object" || err === null) return "unknown";
  const e = err as { name?: unknown; message?: unknown; output?: { statusCode?: unknown } };
  const message = typeof e.message === "string" ? e.message : "";
  const status = typeof e.output?.statusCode === "number" ? e.output.statusCode : undefined;
  if (/Bad MAC/i.test(message)) return "bad_mac";
  if (/No (matching )?sessions?( record| found)?/i.test(message)) return "no_session";
  if (/Key used already or never filled|Invalid PreKey ID/i.test(message)) return "missing_prekey";
  if (/Connection Closed|Connection was lost|Timed Out/i.test(message)) return "connection_closed";
  if (status !== undefined) return `status_${status}`;
  const name = typeof e.name === "string" && /^[A-Za-z]{1,40}$/.test(e.name) ? e.name : "Error";
  return name;
}

/**
 * Baileys' own logs can carry phone numbers and JIDs in their objects, so only the (redacted)
 * message text of warnings and errors is passed on, never creds, keys or message bodies. Known
 * problems are counted through `onProblem` with a fixed cause.
 */
export function quietBaileysLogger(
  log: (line: string) => void,
  onProblem?: (problem: BaileysProblem, cause: string) => void,
): WhatsAppLogger {
  const say = (level: string) => (obj: unknown, msg?: string) => {
    const text = msg ?? (typeof obj === "string" ? obj : "");
    if (!text) return;
    const problem = PROBLEMS.find(([needle]) => text.includes(needle))?.[1];
    if (problem) {
      const cause = errorCause(obj);
      onProblem?.(problem, cause);
      log(`baileys ${level}: ${redact(text)} ${JSON.stringify({ event: problem, cause })}`);
      return;
    }
    log(`baileys ${level}: ${redact(text)}`);
  };
  const logger: WhatsAppLogger = {
    level: "warn",
    child: () => logger,
    trace: () => undefined,
    debug: () => undefined,
    info: () => undefined,
    warn: say("warn"),
    error: say("error"),
  };
  return logger;
}

type ConsoleMethod = "log" | "info" | "debug" | "trace" | "warn" | "error";

/**
 * libsignal (a Baileys dependency) writes to the global console, and some of those lines dump a
 * whole Signal session, private ratchet keys included ("Closing session: SessionEntry {…}"). The
 * gateway never uses the console itself (conventions §2), so once this is installed:
 * `log`/`info`/`debug`/`trace` are dropped, and `warn`/`error` keep only their first argument when
 * it is a string, redacted. Objects are never printed. Returns a function that restores the console.
 */
export function guardConsole(log: (line: string) => void): () => void {
  const original = new Map<ConsoleMethod, (...args: unknown[]) => void>();
  const methods: ConsoleMethod[] = ["log", "info", "debug", "trace", "warn", "error"];
  for (const method of methods) {
    original.set(method, console[method]);
    console[method] =
      method === "warn" || method === "error"
        ? (...args: unknown[]) => {
            const [first] = args;
            if (typeof first === "string" && first.trim() !== "") {
              log(`console ${method}: ${redact(first.split("\n")[0] ?? "")}`);
            }
          }
        : () => undefined;
  }
  return () => {
    for (const [method, fn] of original) console[method] = fn;
  };
}
