import { KeyRound } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { requireStep } from "@/lib/dal";
import { db } from "@/lib/db";
import { stepNumber } from "@/lib/steps";
import { loadVault, vaultEnabled } from "@/lib/vault";
import {
  actionsClass,
  buttonClass,
  Group,
  Lead,
  MemberAvatar,
  Notice,
  Screen,
  StatusChip,
  Title,
} from "../../_components/ui";
import { finishSchool } from "../actions";

export const metadata: Metadata = { title: "Add your children's school logins" };

/**
 * No page-wide `<Loading />`: it reads the session, so it blocks on the server and a tap keeps
 * the step on screen until this one is ready. A skeleton showed for React's ~300 ms minimum on
 * every step and then the page jumped in under it.
 */
export const instant = false;

/**
 * Flow A step 8: a parent adds each child's school portal logins to the family Vault (ADR-0017,
 * ADR-0025). "Add" opens the add-login form, which posts straight to the vault service and comes
 * back here. Optional: Continue works with none. Children never see this step.
 */
export default function SchoolPage({ searchParams }: PageProps<"/start/school">) {
  return <School searchParams={searchParams} />;
}

async function School({
  searchParams,
}: {
  searchParams: PageProps<"/start/school">["searchParams"];
}) {
  const p = await requireStep("school");
  const q = await searchParams;
  const vault = await loadVault(db(), p.userId);
  const children =
    vault.kind === "parent"
      ? vault.people.filter((c) => c.member.role === "child" || c.member.role === "child_profile")
      : [];
  const enabled = vaultEnabled();
  return (
    <Screen step={stepNumber(p.role, "school")}>
      <Title>Add your children&rsquo;s school logins</Title>
      <Lead>
        Saved in the family Vault. The AI never sees the passwords. If a portal asks for Singpass or
        a code, Otie asks you on your phone.
      </Lead>
      {typeof q["saved"] === "string" && (
        <Notice tone="info" className="mt-6">
          Saved. Otie asks you before it uses it for the first time.
        </Notice>
      )}
      {typeof q["error"] === "string" && (
        <Notice className="mt-6" role="alert">
          That login wasn&rsquo;t saved. Try Add again.
        </Notice>
      )}
      {children.length > 0 ? (
        <Group as="ul" className="mt-8">
          {children.map(({ member: c, logins }) => (
            <li key={c.id} className="flex items-center gap-3 p-4">
              <MemberAvatar name={c.name} colour={c.colour} />
              <div className="min-w-0 flex-1">
                <h2 className="text-base font-medium">{c.name}</h2>
                <p className="text-[14px] text-muted">
                  {logins.length > 0
                    ? logins.map((l) => l.label).join(", ")
                    : "SLS and Classroom (MIMS), …"}
                </p>
              </div>
              {logins.length > 0 && <StatusChip>Saved</StatusChip>}
              {enabled ? (
                <Link
                  href={`/vault/add?member=${c.id}&return=/start/school`}
                  className={buttonClass.small}
                  aria-label={`Add a login for ${c.name}`}
                >
                  Add
                </Link>
              ) : (
                <button className={buttonClass.small} disabled aria-disabled>
                  Add
                </button>
              )}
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
            {enabled
              ? "Otie only reads with these logins, never submits anything, and asks you before the first use. You can pause or remove them any time in the Vault."
              : "Saving school logins isn't set up on this server yet."}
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
