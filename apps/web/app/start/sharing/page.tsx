import { BookOpen, Lock, Users } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";
import { requireStep } from "@/lib/dal";
import { stepNumber } from "@/lib/steps";
import {
  actionsClass,
  buttonClass,
  Group,
  Lead,
  Loading,
  Notice,
  Screen,
  Title,
} from "../../_components/ui";
import { finishSharing } from "../actions";

export const metadata: Metadata = { title: "What the family sees" };

const ROWS = [
  {
    icon: Users,
    title: "Family pages and plans",
    body: "Both parents can manage these. Children see the pages you choose.",
  },
  {
    icon: Lock,
    title: "Private conversations",
    body: "Your family can't open each other's chats with Otie.",
  },
  {
    icon: BookOpen,
    title: "Family items from your accounts",
    body: "School dates, pickups and trips go on Family Week. Your work calendar shows only as busy or free.",
  },
];

/**
 * Flow B step 8 (the second parent, reusing the demo's "boundaries" screen): what the family sees
 * from their accounts. Per-account choices ("family items" or "busy or free only") come with the
 * connectors work; this step records that they reviewed the defaults.
 */
export default function SharingPage({ searchParams }: PageProps<"/start/sharing">) {
  return (
    <Suspense fallback={<Loading />}>
      <Sharing searchParams={searchParams} />
    </Suspense>
  );
}

async function Sharing({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const p = await requireStep("sharing");
  const error = (await searchParams)["error"] === "review";
  return (
    <Screen step={stepNumber(p.role, "sharing")}>
      <Title>Together doesn&rsquo;t mean everything is shared</Title>
      <Lead>
        Otie uses shared family information to help everyone. Your accounts and your chat stay
        yours.
      </Lead>
      <Group as="ul" className="mt-8">
        {ROWS.map((r) => (
          <li key={r.title} className="flex gap-3 p-4">
            <r.icon aria-hidden className="mt-0.5 size-5 shrink-0 text-accent" strokeWidth={1.75} />
            <div>
              <h2 className="text-base font-medium">{r.title}</h2>
              <p className="text-[14px] leading-relaxed text-muted">{r.body}</p>
            </div>
          </li>
        ))}
      </Group>
      <form action={finishSharing} className="mt-6 flex flex-1 flex-col">
        <label className="flex cursor-pointer items-start gap-3 text-[15px]">
          <input
            type="checkbox"
            name="reviewed"
            required
            className="mt-1 size-4 accent-[var(--color-ink)]"
          />
          <span>
            I&rsquo;ve reviewed what the family sees. I can change it in Family and access.
          </span>
        </label>
        {error && (
          <Notice role="alert" className="mt-4">
            Tick the box to say you&rsquo;ve reviewed it.
          </Notice>
        )}
        <div className={actionsClass}>
          <button className={buttonClass.primary}>Looks good</button>
        </div>
      </form>
    </Screen>
  );
}
