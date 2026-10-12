import { CalendarDays, Check, ShieldCheck } from "lucide-react";
import type { Metadata } from "next";
import Image from "next/image";
import { Suspense } from "react";
import { APP_CATALOG, appsFor, type CatalogApp, CONNECTABLE_TOOLKITS } from "@/lib/apps";
import { connector } from "@/lib/connector";
import { requireStep } from "@/lib/dal";
import { db } from "@/lib/db";
import { type AppRowStatus, getProgress, syncAppStatuses } from "@/lib/onboarding";
import {
  actionsClass,
  buttonClass,
  Eyebrow,
  Group,
  Lead,
  Loading,
  LogoTile,
  Notice,
  Screen,
  StatusChip,
  Title,
} from "../../_components/ui";
import { finishApps } from "../actions";

export const metadata: Metadata = { title: "Connect apps" };

/**
 * Step 3 — Connect apps (optional; docs/research/apps-step.md §4). Each card connects one app
 * through Composio (ADR-0019) with one tap; the catalog in lib/apps.ts drives the list.
 */
export default function AppsPage({ searchParams }: PageProps<"/onboarding/apps">) {
  return (
    <Suspense fallback={<Loading />}>
      <Apps searchParams={searchParams} />
    </Suspense>
  );
}

async function Apps({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const first = await requireStep("apps");
  // Show Composio's current view (connected / needs reconnecting); best effort.
  try {
    await syncAppStatuses(
      db(),
      first.userId,
      await connector().statuses(first.userId),
      CONNECTABLE_TOOLKITS,
    );
  } catch {
    // Composio unreachable: show what we last knew.
  }
  const progress = (await getProgress(db(), first.userId)) ?? first;
  const sp = await searchParams;
  const failedApp = APP_CATALOG.find((a) => a.id === sp["app"])?.name ?? "That app";
  const notice =
    sp["error"] === "cancelled"
      ? `${failedApp} didn't connect. Try again, or skip for now.`
      : sp["error"] === "unavailable"
        ? `We couldn't reach ${failedApp} right now. Try again in a few minutes, or skip for now.`
        : null;
  const anyConnected = Object.values(progress.apps).includes("ok");

  return (
    <Screen step={3}>
      <Eyebrow>Optional</Eyebrow>
      <Title>Connect your apps</Title>
      <Lead>
        Rift is more helpful when it can see your calendar and mail. Pick any, or add them later
        from WhatsApp.
      </Lead>
      {notice && <Notice className="mt-6">{notice}</Notice>}
      <Group as="ul" className="mt-8">
        {appsFor(progress.email).map((app) => (
          <AppRow
            key={app.id}
            app={app}
            status={app.toolkit ? (progress.apps[app.toolkit] ?? null) : null}
          />
        ))}
      </Group>
      <p className="mt-4 flex items-start gap-2 text-[14px] leading-relaxed text-muted">
        <ShieldCheck aria-hidden className="mt-0.5 size-4 shrink-0" />
        You sign in on each app&rsquo;s own page. Rift asks before it sends, books or changes
        anything.
      </p>
      <form action={finishApps} className="flex flex-1 flex-col">
        <div className={actionsClass}>
          <button className={buttonClass.primary}>
            {anyConnected ? "Continue" : "Skip for now"}
          </button>
        </div>
      </form>
    </Screen>
  );
}

function AppRow({ app, status }: { app: CatalogApp; status: AppRowStatus | null }) {
  const connected = status === "ok";
  return (
    <li className="flex items-center gap-3 p-4">
      <LogoTile>
        {app.logo ? (
          <Image src={app.logo} alt="" width={24} height={24} />
        ) : (
          <CalendarDays className="size-5 text-muted" strokeWidth={1.75} />
        )}
      </LogoTile>
      <div className="min-w-0 flex-1">
        <h2 className="text-base leading-snug font-medium">{app.name}</h2>
        <p className="text-[14px] leading-snug text-pretty text-muted">
          {status === "needs_reauth" ? (
            <span className="font-medium text-danger">Needs reconnecting</span>
          ) : (
            app.oneLine
          )}
        </p>
      </div>
      {app.status === "soon" ? (
        <StatusChip tone="muted">Soon</StatusChip>
      ) : connected ? (
        <StatusChip>
          <Check aria-hidden className="size-3.5" strokeWidth={2.5} />
          Connected
        </StatusChip>
      ) : (
        <a
          href={`/api/apps/connect?app=${app.id}`}
          className={buttonClass.small}
          aria-label={`${status === "needs_reauth" ? "Reconnect" : "Connect"} ${app.name}`}
        >
          {status === "needs_reauth" ? "Reconnect" : "Connect"}
        </a>
      )}
    </li>
  );
}
