import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { requireMember } from "@/lib/dal";
import { db } from "@/lib/db";
import { leavePreview } from "@/lib/family";
import { leaveScreen } from "@/lib/leave-copy";
import { buttonClass, Group, Lead, Loading, Notice, Screen, Title } from "../../_components/ui";
import { LeaveForm } from "./leave-form";

export const metadata: Metadata = { title: "Leave the family" };

/**
 * Leaving the family (ADR-0021 as built): a confirm screen that says exactly what happens, from
 * the database's own preview. The admin hands the admin role to the co-admin in the same step;
 * alone, they close the family; with others and no co-admin, they can't leave yet.
 */
export default function LeavePage() {
  return (
    <Suspense fallback={<Loading />}>
      <Leave />
    </Suspense>
  );
}

async function Leave() {
  const p = await requireMember();
  const preview = await leavePreview(db(), p.userId);
  if (!preview)
    return (
      <Screen>
        <Title>Leave the family</Title>
        <Notice className="mt-8">You&rsquo;re not in a family.</Notice>
      </Screen>
    );
  const screen = leaveScreen(preview);
  return (
    <Screen
      actions={
        <div className="space-y-2">
          {screen.button ? (
            <LeaveForm label={screen.button} newAdmin={screen.newAdmin} />
          ) : (
            <Link href="/family" className={buttonClass.primary}>
              Family and access
            </Link>
          )}
          <Link href="/settings" className={`${buttonClass.quiet} w-full`}>
            {screen.button ? "Stay in the family" : "Back to settings"}
          </Link>
        </div>
      }
    >
      <Title>{screen.title}</Title>
      <Lead>{screen.lead}</Lead>
      {screen.points.length > 0 && (
        <Group as="ul" className="mt-8">
          {screen.points.map((line) => (
            <li key={line} className="p-4 text-[15px] leading-relaxed">
              {line}
            </li>
          ))}
        </Group>
      )}
    </Screen>
  );
}
