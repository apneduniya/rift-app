import { type ChatStyle, MEMBER_COLOURS, type MemberColour } from "@rift/db";
import type { Metadata } from "next";
import { requireStep } from "@/lib/dal";
import { db } from "@/lib/db";
import { getFamily } from "@/lib/family";
import { STYLES_FOR } from "@/lib/onboarding";
import { stepNumber } from "@/lib/steps";
import { STYLE_COPY } from "@/lib/style";
import { FilmHead, StartFrame } from "../../_components/onboarding";
import { SignUpCard } from "../_components/start-card";
import { PersonalityForm } from "./personality-form";

export const metadata: Metadata = { title: "How should I talk to you?" };

/**
 * No page-wide `<Loading />`: it reads the session, so it blocks on the server and a tap keeps
 * the step on screen until this one is ready. A skeleton showed for React's ~300 ms minimum on
 * every step and then the page jumped in under it.
 */
export const instant = false;

/**
 * Flow A step 6 / Flow C step 4 (rows O4 and O5, prototype `index.html?step=3`): each person
 * picks how Otie talks to them in their own chat, and their colour on the family calendar (no
 * two members share one). Otie changes outfit and says that style's sample as they pick, and the
 * disc takes their colour (CSS only). "Recommended" is fixed until Phase 2 reads mail (§6 #14):
 * short and direct for parents, the study buddy for children.
 */
export default function PersonalityPage() {
  return <Personality />;
}

async function Personality() {
  const p = await requireStep("personality");
  const family = await getFamily(db(), p.userId);
  const child = p.role === "child";
  const styles: readonly ChatStyle[] = STYLES_FOR[child ? "child" : "parent"];
  const takenBy = new Map(
    (family?.members ?? [])
      .filter((m) => !m.isMe && m.colour)
      .map((m) => [m.colour as MemberColour, m.name.split(" ")[0] ?? m.name]),
  );
  const colours = MEMBER_COLOURS.map((c) => ({ id: c, takenBy: takenBy.get(c) ?? null }));
  const free = colours.find((c) => !c.takenBy)?.id ?? null;
  return (
    <StartFrame
      step={stepNumber(p.role, "personality")}
      exit
      pose={child ? "school" : "direct"}
      talk={Object.fromEntries(styles.map((s) => [s, STYLE_COPY[s].sample]))}
      card={<SignUpCard p={p} />}
    >
      <FilmHead
        title="How should I talk to you?"
        sub="Each person chooses their own. It only changes your own chat with Otie."
      />
      <PersonalityForm
        styles={[...styles]}
        recommended={child ? "study_buddy" : "direct"}
        colours={colours}
        defaults={{
          style: p.member?.style ?? (child ? "study_buddy" : "direct"),
          colour: (p.member?.colour ?? free) as MemberColour | null,
        }}
      />
    </StartFrame>
  );
}
