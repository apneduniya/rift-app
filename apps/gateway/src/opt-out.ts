/**
 * STOP and START (OT-002, ADR-0002 §3 as built). Only a short message that is clearly one or the
 * other counts, so "stop summaries" (summary-reply.ts) or "can you stop the 7am reminder?" still
 * reach their own handling. Decided in code, never by the model. Bare words that also answer a
 * question ("block" for "block 4–5pm?", "mat bhejo" for "send this note?") don't count.
 */
const STOP =
  /^(please )?(stop|stop it|stop all|stop now|stop please|unsubscribe|unsub|block me|block this number|opt out|optout|opt-out|stop (messaging|texting|sending|message|msg)( me)?( messages)?|stop messages|no more messages|(don't|do not|dont) (message|text|msg) me( anymore| again)?|band karo|bas karo|message mat karo|messages? mat bhejo|बंद करो|मैसेज मत करो|मैसेज मत भेजो)( please| now)?$/;
const START =
  /^(start|unstop|resume|subscribe|opt in|optin|opt-in|start again|start messages|start messaging( me)?|shuru karo|शुरू करो|शुरू)( please)?$/;

export type OptKeyword = "stop" | "start";

export function optKeyword(text: string): OptKeyword | null {
  const t = text
    .trim()
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, " ")
    .replace(/[\s.!?।]+$/u, "");
  if (STOP.test(t)) return "stop";
  if (START.test(t)) return "start";
  return null;
}

/** Said once, in the person's own chat, as the answer to what they just sent. */
export const OPT_REPLIES = {
  stopped:
    "OK, I've stopped. I won't send you reminders, alerts, summaries or anything else. Send START any time to turn me back on.",
  started:
    "Welcome back. I'm on again, so reminders, alerts and summaries will reach you here. Send STOP any time to pause everything.",
  reminder:
    "You've stopped messages from me, so I can't help here right now. Send START to turn me back on.",
} as const;
