import type { ChatStyle } from "@rift/db";
import Image from "next/image";

/**
 * Otie in the page head (the approved UI's poses, public/otie/*.webp, converted from the
 * prototype's PNGs at 2× display size). `flip` mirrors a pose so Otie faces the page; `peek`
 * stands lower, peering over the head's line. Motion is CSS only (globals.css `.otie-rise`).
 */
const POSES = {
  wave: { h: 474 },
  think: { h: 472 },
  mail: { h: 468 },
  phone: { h: 488 },
  eyes: { h: 614 },
  school: { h: 472, flip: true },
  celebrate: { h: 460 },
  peek: { h: 262, peek: true },
  direct: { h: 462 },
  warm: { h: 466, flip: true },
  playful: { h: 570 },
} as const satisfies Record<string, { h: number; flip?: boolean; peek?: boolean }>;

export type Pose = keyof typeof POSES;

/** The pose that matches how Otie talks to this person (Study buddy wears the school outfit). */
export function talkPose(style: ChatStyle | null | undefined): Pose {
  if (style === "warm" || style === "playful" || style === "direct") return style;
  return style === "study_buddy" ? "school" : "direct";
}

/** One line per personality; Study buddy uses the direct line until it has its own (D8). */
export function say(
  style: ChatStyle | null | undefined,
  lines: { direct: string; warm: string; playful: string },
): string {
  return style === "warm" ? lines.warm : style === "playful" ? lines.playful : lines.direct;
}

export function Otie({ pose }: { pose: Pose }) {
  const p: { h: number; flip?: boolean; peek?: boolean } = POSES[pose];
  return (
    <span aria-hidden className="otie-box">
      <span className="otie-rise otie-rig">
        <Image
          src={`/otie/otie-${pose}.webp`}
          alt=""
          width={400}
          height={p.h}
          priority
          unoptimized
          className={`otie-img${p.flip ? " flip" : ""}${p.peek ? " peek" : ""}`}
        />
      </span>
    </span>
  );
}

/**
 * What Otie says, in the space the head keeps for it, so showing it never moves the page. Server
 * rendered; `role=status` so a line that changes after an action is read out.
 */
export function OtieSays({ children }: { children: string | null | undefined }) {
  return (
    <div className="otie-say">
      {children ? (
        <p className="otie-bubble otie-pop" role="status">
          {children}
        </p>
      ) : null}
    </div>
  );
}
