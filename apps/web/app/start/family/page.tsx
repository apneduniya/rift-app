import type { Metadata } from "next";
import { requireStep } from "@/lib/dal";
import { db } from "@/lib/db";
import { getFamily } from "@/lib/family";
import { partnerSuggestion } from "@/lib/profile";
import { stepNumber } from "@/lib/steps";
import {
  actionsClass,
  buttonClass,
  inputClass,
  labelClass,
  Lead,
  Screen,
  Title,
} from "../../_components/ui";
import { FamilyView } from "../../family/_components/family-view";
import { finishFamily } from "../actions";

export const metadata: Metadata = { title: "Bring in your family" };

/**
 * No page-wide `<Loading />`: it reads the session, so it blocks on the server and a tap keeps
 * the step on screen until this one is ready. A skeleton showed for React's ~300 ms minimum on
 * every step and then the page jumped in under it.
 */
export const instant = false;

/**
 * Flow A step 7: invite the co-admin and the children. A child with a phone gets their own chat;
 * a young child is a profile the parents manage. Invites can also wait for later (Family and
 * access). Filled in from "What I learned" (ADR-0023): children confirmed there are already
 * profiles here (invite one to give them their own chat), and a confirmed partner fills in the
 * co-admin row.
 */
export default function FamilyStepPage() {
  return <FamilyStep />;
}

async function FamilyStep() {
  const p = await requireStep("family");
  const [family, partner] = await Promise.all([
    getFamily(db(), p.userId),
    partnerSuggestion(db(), p.userId),
  ]);
  return (
    <Screen step={stepNumber(p.role, "family")}>
      <Title>Bring in your family</Title>
      <Lead>
        Everyone chats with the same Otie number, each in their own chat. Send each person their own
        link.
      </Lead>
      {family && <FamilyView family={family} suggestedPartner={partner} />}
      <form action={finishFamily} className="mt-8 flex flex-1 flex-col">
        <label htmlFor="familyName" className={labelClass}>
          Your family&rsquo;s name (optional)
        </label>
        <input
          id="familyName"
          name="familyName"
          maxLength={40}
          defaultValue={family?.name ?? ""}
          placeholder="e.g. The Chauhans"
          className={`${inputClass} mt-2`}
        />
        <p className="mt-2 text-[13px] text-muted">
          Shown on invites, so people know it&rsquo;s you.
        </p>
        <div className={actionsClass}>
          <button className={buttonClass.primary}>Continue</button>
        </div>
      </form>
    </Screen>
  );
}
