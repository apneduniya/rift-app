import { type ChatStyle, MEMBER_COLOURS, type MemberColour } from "@rift/db";
import type { Metadata } from "next";
import { Suspense } from "react";
import { requireStep } from "@/lib/dal";
import { db } from "@/lib/db";
import { getFamily } from "@/lib/family";
import { STYLES_FOR } from "@/lib/onboarding";
import { stepNumber } from "@/lib/steps";
import { Lead, Loading, Screen, Title } from "../../_components/ui";
import { PersonalityForm } from "./personality-form";

export const metadata: Metadata = { title: "How should I talk to you?" };

/**
 * Flow A step 6 / Flow C step 4: each person picks how Otie talks to them in their own chat, and
 * their colour on the family calendar (no two members share one). It doesn't change anyone
 * else's Otie. "Recommended" comes from how they write mail once Phase 2 reads it; until then
 * short and direct for parents, the study buddy for children.
 */
export default function PersonalityPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Personality />
    </Suspense>
  );
}

async function Personality() {
  const p = await requireStep("personality");
  const family = await getFamily(db(), p.userId);
  const child = p.role === "child";
  const styles: readonly ChatStyle[] = STYLES_FOR[child ? "child" : "parent"];
  const taken = new Set(
    (family?.members ?? []).filter((m) => !m.isMe && m.colour).map((m) => m.colour),
  );
  const colours = MEMBER_COLOURS.map((c) => ({ id: c, taken: taken.has(c) }));
  const free = colours.find((c) => !c.taken)?.id ?? null;
  return (
    <Screen step={stepNumber(p.role, "personality")}>
      <Title>How should I talk to you?</Title>
      <Lead>
        Pick a style for your own chat with Otie, and your colour on the family calendar. You can
        change both later.
      </Lead>
      <PersonalityForm
        styles={[...styles]}
        recommended={child ? "study_buddy" : "direct"}
        colours={colours}
        defaults={{
          style: p.member?.style ?? (child ? "study_buddy" : "direct"),
          colour: (p.member?.colour ?? free) as MemberColour | null,
        }}
      />
    </Screen>
  );
}
