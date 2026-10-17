import { KeyRound } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";
import { requireStep } from "@/lib/dal";
import { db } from "@/lib/db";
import { getFamily } from "@/lib/family";
import { stepNumber } from "@/lib/steps";
import {
  actionsClass,
  buttonClass,
  Group,
  Lead,
  Loading,
  MemberAvatar,
  Notice,
  Screen,
  StatusChip,
  Title,
} from "../../_components/ui";
import { finishSchool } from "../actions";

export const metadata: Metadata = { title: "Add your children's school logins" };

/**
 * Flow A step 8: a parent adds each child's school portal logins to the family Vault (ADR-0017).
 * The Vault is Phase 2, so saving is off ("coming soon"); the screen and route stay so the order
 * doesn't change. Children never see this step.
 */
export default function SchoolPage() {
  return (
    <Suspense fallback={<Loading />}>
      <School />
    </Suspense>
  );
}

async function School() {
  const p = await requireStep("school");
  const family = await getFamily(db(), p.userId);
  const children = (family?.members ?? []).filter(
    (m) => m.role === "child" || m.role === "child_profile",
  );
  return (
    <Screen step={stepNumber(p.role, "school")}>
      <Title>Add your children&rsquo;s school logins</Title>
      <Lead>
        Saved in the family Vault. The AI never sees the passwords. If a portal asks for Singpass or
        a code, Otie asks you on your phone.
      </Lead>
      {children.length > 0 ? (
        <Group as="ul" className="mt-8">
          {children.map((c) => (
            <li key={c.id} className="flex items-center gap-3 p-4">
              <MemberAvatar name={c.name} colour={c.colour} />
              <div className="min-w-0 flex-1">
                <h2 className="text-base font-medium">{c.name}</h2>
                <p className="text-[14px] text-muted">SLS and Classroom, Parents Gateway, …</p>
              </div>
              <button className={buttonClass.small} disabled aria-disabled>
                Add
              </button>
            </li>
          ))}
        </Group>
      ) : (
        <p className="mt-8 text-[15px] text-muted">
          Add your children on the previous step, or later in Family and access.
        </p>
      )}
      <Notice tone="info" className="mt-6">
        <span className="flex gap-2.5">
          <KeyRound aria-hidden className="mt-0.5 size-4 shrink-0 text-accent" />
          <span>
            School logins are coming soon. <StatusChip tone="muted">Soon</StatusChip>
          </span>
        </span>
      </Notice>
      <form action={finishSchool} className="flex flex-1 flex-col">
        <div className={actionsClass}>
          <button className={buttonClass.primary}>Continue</button>
        </div>
      </form>
    </Screen>
  );
}
