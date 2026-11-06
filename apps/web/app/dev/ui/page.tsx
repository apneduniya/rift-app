import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import type { ShellData } from "@/lib/shell";
import { AppShell } from "../../_components/app-shell";
import { ConfirmDialog } from "../../_components/confirm-dialog";
import { Drawer } from "../../_components/drawer";
import { PageHead } from "../../_components/page-head";
import { TabLinks } from "../../_components/tabs";
import {
  Banner,
  buttonClass,
  Card,
  EmptyState,
  Loading,
  MemberAvatar,
  Skeleton,
  StatusChip,
} from "../../_components/ui";

export const metadata: Metadata = { title: "UI kit (development)" };

/**
 * The Otie UI kit on one page (WP0, docs/design/otie-ui-integration.md §8): the shell, the page
 * head with Otie, cards, pills, buttons, member colours, banners, tabs, a drawer and a confirm.
 * Fictional data only, no database. Development and acceptance only: needs RIFT_DEV_UI=1 and is
 * never available in deployed production (RIFT_ENV=production).
 */
export default function UiKitPage({ searchParams }: PageProps<"/dev/ui">) {
  return (
    <Suspense fallback={<Loading />}>
      <UiKit searchParams={searchParams} />
    </Suspense>
  );
}

const COLOURS = ["sky", "teal", "gold", "plum", "coral", "sage", "cinnamon", "rose"] as const;
const PEOPLE = ["Maya", "Arjun", "Aarav", "Ethan", "Priya", "Wei", "Anika", "Ravi"];

const SHELL: ShellData = {
  name: "Maya Tan",
  roleLabel: "Parent · owner",
  family: "Tan family",
  colour: "sky",
  style: "warm",
  parent: true,
  pending: 3,
  schools: [
    { key: "aarav", name: "Aarav", me: false },
    { key: "ethan", name: "Ethan", me: false },
  ],
  trips: [
    {
      id: "00000000-0000-4000-8000-000000000001",
      title: "Penang",
      label: "Penang trip",
      short: "Penang",
    },
  ],
};

async function noop(): Promise<void> {
  "use server";
}

async function UiKit({ searchParams }: { searchParams: PageProps<"/dev/ui">["searchParams"] }) {
  await connection();
  if (process.env["RIFT_ENV"] === "production" || process.env["RIFT_DEV_UI"] !== "1") notFound();
  const q = await searchParams;
  const tab = q["tab"] === "history" ? "history" : "waiting";
  return (
    <AppShell shell={SHELL} current="home">
      <PageHead
        eyebrow="Development · UI kit"
        title="The Otie UI kit"
        sub="Every shared building block from the approved UI, in one place. Fictional data."
        pose="wave"
        line="Everyone has their own colour, so you always know who has what."
        actions={
          <>
            <Link href="/dev/ui?drawer=1" scroll={false} className={buttonClass.smallDark}>
              Open a drawer
            </Link>
            <ConfirmDialog
              trigger="Remove something"
              title="Remove this?"
              confirmLabel="Remove"
              danger
              action={noop}
            >
              <p>It stops working now. This is a fictional example.</p>
            </ConfirmDialog>
          </>
        }
      />
      <div className="otie-page">
        <div className="otie-cols otie-in">
          <div className="otie-stack">
            <Card title="Buttons" meta="prototype .b">
              <div className="flex flex-wrap items-center gap-2.5">
                <button className={buttonClass.smallDark}>Yes, send</button>
                <button className={buttonClass.small}>No</button>
                <button className={buttonClass.quiet}>Cancel</button>
                <a href="#main" className={buttonClass.link}>
                  Details
                </a>
                <button className={buttonClass.smallDanger}>Remove</button>
              </div>
              <div className="mt-4 grid gap-2.5 sm:grid-cols-2">
                <button className={buttonClass.primary}>Continue</button>
                <button className={buttonClass.secondary}>Not now</button>
              </div>
            </Card>
            <Card title="Pills" meta="readable without colour">
              <div className="flex flex-wrap gap-2">
                <StatusChip tone="ok">Connected</StatusChip>
                <StatusChip tone="sky">Waiting</StatusChip>
                <StatusChip tone="warn">Needs a login check</StatusChip>
                <StatusChip tone="bad">Late</StatusChip>
                <StatusChip tone="muted">Undone</StatusChip>
                <StatusChip tone="line">Read only</StatusChip>
              </div>
            </Card>
            <Card title="Banners">
              <div className="flex flex-col gap-3">
                <Banner
                  title="SLS is waiting for a login check"
                  action={<button className={buttonClass.smallDark}>Do the check</button>}
                >
                  This page shows the last data until then.
                </Banner>
                <Banner tone="sky" title="Waiting for Arjun">
                  Otie asked in Arjun&rsquo;s chat.
                </Banner>
                <Banner tone="bad" title="A calendar didn't update">
                  Otie tries again soon.
                </Banner>
              </div>
            </Card>
          </div>
          <div className="otie-stack">
            <Card title="Member colours" meta="8 names, AA initials">
              <ul className="grid grid-cols-[repeat(auto-fill,minmax(72px,1fr))] gap-4">
                {COLOURS.map((c, i) => (
                  <li key={c} className="flex flex-col items-center gap-1.5 text-[13px]">
                    <MemberAvatar name={PEOPLE[i] ?? "?"} colour={c} size="lg" />
                    {c}
                  </li>
                ))}
              </ul>
            </Card>
            <Card title="Tabs">
              <TabLinks
                label="Approvals"
                current={tab}
                tabs={[
                  { id: "waiting", href: "/dev/ui", label: "Waiting", count: 3 },
                  { id: "history", href: "/dev/ui?tab=history", label: "History", count: 4 },
                ]}
              />
            </Card>
            <Card title="Empty and loading">
              <EmptyState title="Nothing is waiting for your yes.">
                When Otie needs one, it asks here and in your chat.
              </EmptyState>
              <div className="mt-4 grid gap-2.5" aria-hidden>
                <Skeleton className="h-4 w-2/5" />
                <Skeleton className="h-12 w-full" />
              </div>
            </Card>
          </div>
        </div>
      </div>
      {q["drawer"] === "1" ? (
        <Drawer
          eyebrow="Family Week"
          title="Ethan's swim"
          sub="Tuesday · 5:30pm"
          closeHref="/dev/ui"
          footer={
            <>
              <button className={buttonClass.smallDark}>Send the ask</button>
              <Link href="/dev/ui" scroll={false} className={buttonClass.quiet}>
                Close
              </Link>
            </>
          }
        >
          <p className="text-ink-2">A drawer is a search param on its page, so a link opens it.</p>
        </Drawer>
      ) : null}
    </AppShell>
  );
}
