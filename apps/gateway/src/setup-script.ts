import type { OutboundMessage } from "@rift/channels";

/**
 * The fixed setup script (pre-plan-chat §3): what Otie says to people who haven't finished setup.
 * Plain code and canned copy, no model, so it costs no tokens (ADR-0005 §0). Sign-up is open
 * (Adarsh, 2026-10-12): anyone who messages gets the setup link.
 */
export type ScriptState =
  /** Number not linked to any account. Only the generic setup link (it starts with sign-in). */
  | { kind: "new" }
  /** Number linked, sign-up not finished in the portal yet: `resumeUrl` signs in and resumes. */
  | { kind: "needs_setup"; resumeUrl: string }
  /** Set up, but their AI plan isn't connected (signed out): `reconnectUrl` goes straight there. */
  | { kind: "needs_ai"; firstName: string | null; reconnectUrl?: string };

export interface ScriptLinks {
  setupUrl: string;
  supportEmail: string;
}

const norm = (text: string) =>
  text
    .trim()
    .toLowerCase()
    .replace(/[.!?]+$/, "");
/** Whole-word / whole-phrase match, so "hi" doesn't match "which" or "this". */
const has = (text: string, words: readonly string[]) =>
  words.some((w) =>
    new RegExp(`(^|\\W)${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|\\W)`).test(text),
  );

/** Script replies per number per UTC day; the reply after the last says "tomorrow". */
export const SCRIPT_DAILY_CAP = 20;

/** "Finish setting up": a linked number whose sign-up isn't done (also the one line in groups). */
export const setupLine = (resumeUrl: string) =>
  `Your number is linked. Finish setting up in your browser and I'm ready: ${resumeUrl}`;

/** Reply for one inbound message; `firstToday` is whether this is the first script reply today. */
export function scriptReply(
  state: ScriptState,
  inbound: { text: string; hasMedia: boolean },
  links: ScriptLinks,
  repliesToday: number,
): OutboundMessage | null {
  if (repliesToday >= SCRIPT_DAILY_CAP)
    return repliesToday === SCRIPT_DAILY_CAP
      ? { text: "Let's pick this up tomorrow. Say \"link\" any time you're ready." }
      : null;
  const text = norm(inbound.text);

  if (
    text === "1" ||
    has(text, [
      "how does it work",
      "which ai",
      "anthropic",
      "openai",
      "claude",
      "chatgpt",
      "price",
      "cost",
    ])
  ) {
    return {
      text: "I work on your own AI account: Claude (from Anthropic) or ChatGPT (from OpenAI). You connect it once during setup, in your browser. It takes about 3 minutes.",
    };
  }
  if (text === "2" || has(text, ["what is otie", "what can you do", "what do you do", "help"])) {
    return {
      text: "I help run family life from WhatsApp: who does what this week, school, and trips, with one chat for each of you. It all starts once setup is done.",
    };
  }
  if (text === "3" || has(text, ["human", "person", "support", "contact"])) {
    return {
      text: `You can reach the Otie team at ${links.supportEmail}. We read every message and reply as soon as we can.`,
    };
  }
  if (
    has(text, ["link", "setup", "set up", "start", "continue", "sign up", "hi", "hello", "hey"]) ||
    repliesToday === 0
  ) {
    if (state.kind === "new")
      return {
        text: `Hi, I'm Otie. I help families keep track of everything, right here on WhatsApp.\n\nSetup takes about five minutes in your browser: ${links.setupUrl}`,
        choices: [
          { id: "1", label: "How does it work?" },
          { id: "2", label: "What can you do?" },
          { id: "3", label: "Talk to a person" },
        ],
      };
    if (state.kind === "needs_setup") return { text: setupLine(state.resumeUrl) };
    return {
      text: `${state.firstName ? `Hi ${state.firstName}. ` : ""}I need your AI account connected before I can help. It takes about a minute: ${state.reconnectUrl ?? links.setupUrl}`,
    };
  }
  const finish = state.kind === "needs_setup" ? state.resumeUrl : links.setupUrl;
  if (inbound.hasMedia) {
    return {
      text: `I can't open voice notes or photos until setup is done. Here's where to finish: ${finish}`,
    };
  }
  return repliesToday <= 1
    ? { text: `I can help with that once setup is done. Pick up here: ${finish}` }
    : {
        text: 'Until setup is done I can only help with getting set up. Say "link" for the setup link, or 3 to reach a person.',
      };
}
