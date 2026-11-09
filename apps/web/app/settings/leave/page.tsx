import type { Metadata } from "next";
import Link from "next/link";
import { requireMember } from "@/lib/dal";
import { db } from "@/lib/db";
import { leavePreview } from "@/lib/family";
import { leaveScreen } from "@/lib/leave-copy";
import { loadShell } from "@/lib/shell";
import { AppShell } from "../../_components/app-shell";
import { buttonClass } from "../../_components/ui";
import { LeaveForm } from "./leave-form";

export const metadata: Metadata = { title: "Leave the family" };

/**
 * No page-wide skeleton: it reads the session, so it blocks on the server and a tap keeps the
 * current page (and the tab bar) up until this one is ready. The skeleton showed for React's
 * ~300 ms minimum, without the header or tab bar, and then the page jumped in under it.
 */
export const instant = false;

/**
 * Leaving the family (ADR-0021 as built): a confirm screen that says exactly what happens, from
 * the database's own preview. The admin hands the admin role to the co-admin in the same step;
 * alone, they close the family; with others and no co-admin, they can't leave yet. A page styled
 * like the prototype's dialog (integration doc §2.1: pages stay pages).
 */
export default function LeavePage() {
  return <Leave />;
}

async function Leave() {
  const p = await requireMember();
  const [preview, shell] = await Promise.all([
    leavePreview(db(), p.userId),
    loadShell(db(), p, new Date()),
  ]);
  const screen = preview ? leaveScreen(preview) : null;
  return (
    <AppShell shell={shell} current="settings">
      <div className="flex min-h-[70vh] items-start justify-center pt-10 md:items-center md:pt-0">
        <section
          aria-labelledby="page-title"
          className="otie-in w-full max-w-[520px] rounded-card border border-line bg-white p-6 shadow-float md:p-7"
        >
          <h1 id="page-title" tabIndex={-1} className="text-[22px] leading-snug font-semibold">
            {screen ? screen.title : "Leave the family"}
          </h1>
          {screen ? (
            <>
              <p className="mt-3 text-ink-2">{screen.lead}</p>
              {screen.points.length > 0 && (
                <ul className="mt-3 list-disc space-y-1 pl-5 text-ink-2">
                  {screen.points.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              )}
            </>
          ) : (
            <p className="mt-3 text-ink-2">You&rsquo;re not in a family.</p>
          )}
          <div className="mt-6 flex flex-wrap items-start justify-end gap-2.5">
            <Link href="/settings" className={`${buttonClass.small} min-h-11 px-4`}>
              {screen?.button ? "Stay in the family" : "Back to settings"}
            </Link>
            {screen?.button ? (
              <LeaveForm label={screen.button} newAdmin={screen.newAdmin} />
            ) : screen ? (
              <Link href="/family" className={`${buttonClass.smallDark} min-h-11 px-4`}>
                Family and access
              </Link>
            ) : null}
          </div>
        </section>
      </div>
    </AppShell>
  );
}
