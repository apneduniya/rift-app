import type { ChatStyle, MemberColour } from "@rift/db";

/**
 * How Otie can talk to someone (MVP scope Part 6, "How Otie talks to you"): the name, one line,
 * and a sample reply. Shared by the portal and the worker prompt so they never drift.
 */
export const STYLE_COPY: Record<ChatStyle, { name: string; line: string; sample: string }> = {
  direct: {
    name: "Short and direct",
    line: "One line. Facts first.",
    sample: "Swim moved to 5pm Thu. Pickup is yours.",
  },
  warm: {
    name: "Warm",
    line: "Friendly, a little more detail.",
    sample: "Heads-up: swim is at 5pm on Thursday now. I put the pickup on your calendar.",
  },
  playful: {
    name: "Playful",
    line: "Light, with the otter's humour.",
    sample: "Swim's paddled over to 5pm Thursday. Pickup is yours, captain.",
  },
  study_buddy: {
    name: "Friendly study buddy",
    line: "Encouraging, one step at a time.",
    sample: "Maths WA2 is on Tuesday. Want to do 10 minutes of practice tonight?",
  },
};

export const COLOUR_NAME: Record<MemberColour, string> = {
  cinnamon: "Cinnamon",
  sage: "Sage",
  coral: "Coral",
  plum: "Plum",
  sky: "Blue",
  teal: "Green",
  gold: "Amber",
  rose: "Rose",
};
