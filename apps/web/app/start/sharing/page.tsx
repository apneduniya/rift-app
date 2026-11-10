import { BookOpen, Lock, Users } from "lucide-react";
import type { Metadata } from "next";
import { APP_CATALOG } from "@/lib/apps";
import { type Connection, listConnections } from "@/lib/connections";
import { connector } from "@/lib/connector";
import { requireStep } from "@/lib/dal";
import { db } from "@/lib/db";
import { stepNumber } from "@/lib/steps";
import { FilmHead, StartFrame } from "../../_components/onboarding";
import { actionsClass, buttonClass, Group, Notice } from "../../_components/ui";
import { SignUpCard } from "../_components/start-card";
import { finishSharing } from "../actions";
import { AccountRow } from "../accounts/account-row";

export const metadata: Metadata = { title: "What the family sees" };

/**
 * No page-wide `<Loading />`: it reads the session, so it blocks on the server and a tap keeps
 * the step on screen until this one is ready. A skeleton showed for React's ~300 ms minimum on
 * every step and then the page jumped in under it.
 */
export const instant = false;

const ROWS = [
  {
    icon: Users,
    title: "Family pages and plans",
    body: "The parents (owner and co-admins) can manage these. Everyone else sees the pages you choose.",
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
 * from each of their accounts ("family items" or "busy or free only", busy or free by default),
 * using the Connections data, after reviewing what is shared and what stays private.
 */
export default function SharingPage({ searchParams }: PageProps<"/start/sharing">) {
  return <Sharing searchParams={searchParams} />;
}

async function Sharing({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const p = await requireStep("sharing");
  const error = (await searchParams)["error"] === "review";
  let connections: Connection[] = [];
  try {
    connections = await listConnections(db(), connector(), p.userId);
  } catch {
    // Composio unreachable: the choices can be made later in Connections.
  }
  return (
    <StartFrame
      step={stepNumber(p.role, "sharing")}
      exit
      pose="warm"
      line="Your chat with me stays yours."
      card={<SignUpCard p={p} />}
    >
      <FilmHead
        title="Together doesn't mean everything is shared"
        sub="Otie uses shared family information to help everyone. Your accounts and your chat stay yours."
      />
      <Group as="ul" className="otie-in mt-8">
        {ROWS.map((r) => (
          <li key={r.title} className="flex gap-3 p-4">
            <r.icon aria-hidden className="mt-0.5 size-5 shrink-0 text-accent" strokeWidth={1.75} />
            <div>
              <h2 className="text-[16px] font-semibold">{r.title}</h2>
              <p className="text-[14px] leading-relaxed text-muted">{r.body}</p>
            </div>
          </li>
        ))}
      </Group>
      {connections.length > 0 && (
        <>
          <h2 className="mt-8 text-[15px] font-medium">What the family sees from your accounts</h2>
          <ul className="mt-3 grid grid-cols-1 gap-3">
            {connections.map((c) => (
              <AccountRow
                key={c.account}
                account={c.account}
                apps={c.apps.map((a) => a.name).join(" · ")}
                status={c.status}
                sharing={c.sharing}
                reconnect={
                  APP_CATALOG.find(
                    (x) => x.toolkit === c.apps.find((a) => a.status !== "ok")?.toolkit,
                  )?.id ?? null
                }
              />
            ))}
          </ul>
        </>
      )}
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
    </StartFrame>
  );
}
