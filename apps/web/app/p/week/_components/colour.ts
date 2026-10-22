/**
 * Owner colours on Family Week and Home items (prototype `.wk-it`, `.it`): a light tint of the
 * member colour, a bar on the left, and a ring for an item with an open ask. Static class names
 * (Tailwind sees them here), keyed by the `member_colour` enum; never inline styles (CSP, §2.3).
 */
export interface Tone {
  /** The card's background: 14% of the colour on white (prototype `color-mix`). */
  tint: string;
  /** The 4 px bar on the left (`before:`). */
  bar: string;
  /** The ring for "asked <name>" (in the colour of the person asked). */
  ring: string;
  /** A dot or mini-week mark. */
  fill: string;
}

const NONE: Tone = {
  tint: "bg-[color-mix(in_srgb,var(--color-member-none)_12%,#fff)]",
  bar: "before:bg-member-none",
  ring: "shadow-[inset_0_0_0_2px_var(--color-member-none)]",
  fill: "bg-member-none",
};

const TONES: Record<string, Tone> = {
  sky: {
    tint: "bg-[color-mix(in_srgb,var(--color-member-sky)_14%,#fff)]",
    bar: "before:bg-member-sky",
    ring: "shadow-[inset_0_0_0_2px_var(--color-member-sky)]",
    fill: "bg-member-sky",
  },
  teal: {
    tint: "bg-[color-mix(in_srgb,var(--color-member-teal)_14%,#fff)]",
    bar: "before:bg-member-teal",
    ring: "shadow-[inset_0_0_0_2px_var(--color-member-teal)]",
    fill: "bg-member-teal",
  },
  gold: {
    tint: "bg-[color-mix(in_srgb,var(--color-member-gold)_14%,#fff)]",
    bar: "before:bg-member-gold",
    ring: "shadow-[inset_0_0_0_2px_var(--color-member-gold)]",
    fill: "bg-member-gold",
  },
  plum: {
    tint: "bg-[color-mix(in_srgb,var(--color-member-plum)_14%,#fff)]",
    bar: "before:bg-member-plum",
    ring: "shadow-[inset_0_0_0_2px_var(--color-member-plum)]",
    fill: "bg-member-plum",
  },
  coral: {
    tint: "bg-[color-mix(in_srgb,var(--color-member-coral)_14%,#fff)]",
    bar: "before:bg-member-coral",
    ring: "shadow-[inset_0_0_0_2px_var(--color-member-coral)]",
    fill: "bg-member-coral",
  },
  sage: {
    tint: "bg-[color-mix(in_srgb,var(--color-member-sage)_14%,#fff)]",
    bar: "before:bg-member-sage",
    ring: "shadow-[inset_0_0_0_2px_var(--color-member-sage)]",
    fill: "bg-member-sage",
  },
  cinnamon: {
    tint: "bg-[color-mix(in_srgb,var(--color-member-cinnamon)_14%,#fff)]",
    bar: "before:bg-member-cinnamon",
    ring: "shadow-[inset_0_0_0_2px_var(--color-member-cinnamon)]",
    fill: "bg-member-cinnamon",
  },
  rose: {
    tint: "bg-[color-mix(in_srgb,var(--color-member-rose)_14%,#fff)]",
    bar: "before:bg-member-rose",
    ring: "shadow-[inset_0_0_0_2px_var(--color-member-rose)]",
    fill: "bg-member-rose",
  },
};

export const tone = (colour: string | null | undefined): Tone => (colour && TONES[colour]) || NONE;

/** The people filter (week-filter.tsx) handles up to this many people. */
export const MAX_FILTER = 8;

/**
 * The class that dims an item while its owner (by index in the family) is filtered out: the
 * filter's wrapper carries `data-hide-<index>`. Written out so Tailwind sees each one.
 */
const DIM = [
  "group-data-[hide-0]/wk:opacity-20",
  "group-data-[hide-1]/wk:opacity-20",
  "group-data-[hide-2]/wk:opacity-20",
  "group-data-[hide-3]/wk:opacity-20",
  "group-data-[hide-4]/wk:opacity-20",
  "group-data-[hide-5]/wk:opacity-20",
  "group-data-[hide-6]/wk:opacity-20",
  "group-data-[hide-7]/wk:opacity-20",
] as const;

export const dimFor = (index: number): string => DIM[index] ?? "";

/** The prototype's colour names, for the drawer's "Owner" chip. */
export const COLOUR_NAME: Record<string, string> = {
  sky: "Blue",
  teal: "Green",
  gold: "Amber",
  plum: "Plum",
  coral: "Coral",
  sage: "Sage",
  cinnamon: "Cinnamon",
  rose: "Rose",
};
