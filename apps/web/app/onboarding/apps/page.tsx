import type { Metadata } from "next";
import { Suspense } from "react";
import { APP_CATALOG, appsFor, type CatalogApp, CONNECTABLE_TOOLKITS } from "@/lib/apps";
import { connector } from "@/lib/connector";
import { requireStep } from "@/lib/dal";
import { db } from "@/lib/db";
import { type AppRowStatus, getProgress, syncAppStatuses } from "@/lib/onboarding";
import { buttonClass, Footer, Lead, Loading, Screen, Title } from "../../_components/ui";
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
      <div className="flex items-baseline justify-between gap-3">
        <Title>Connect useful apps</Title>
        <span className="shrink-0 text-sm text-muted">Optional</span>
      </div>
      <Lead>
        Rift works better when it can see your calendar and mail. Pick any. You can add more later
        from WhatsApp.
      </Lead>
      {notice && (
        <p role="status" className="mt-5 rounded-2xl bg-warn-bg p-4 text-base">
          {notice}
        </p>
      )}
      <ul className="mt-6 space-y-3">
        {appsFor(progress.email).map((app) => (
          <AppCard
            key={app.id}
            app={app}
            status={app.toolkit ? (progress.apps[app.toolkit] ?? null) : null}
          />
        ))}
      </ul>
      <p className="mt-4 text-sm text-muted">
        You&rsquo;ll sign in on each app&rsquo;s own page. Rift asks before it sends, books or
        changes anything.
      </p>
      <form action={finishApps} className="mt-auto grid grid-cols-2 gap-3 pt-8">
        <button className={anyConnected ? buttonClass.secondary : buttonClass.primary}>
          Skip for now
        </button>
        <button
          className={anyConnected ? buttonClass.primary : buttonClass.secondary}
          disabled={!anyConnected}
        >
          Continue
        </button>
      </form>
      <Footer />
    </Screen>
  );
}

function AppCard({ app, status }: { app: CatalogApp; status: AppRowStatus | null }) {
  const connected = status === "ok";
  return (
    <li
      className={`flex items-center gap-3 rounded-2xl border p-4 ${connected ? "border-brand-green/40 bg-brand-green/[0.04]" : "border-line bg-white"}`}
    >
      <span
        aria-hidden
        style={{ backgroundColor: app.tint }}
        className="flex size-10 shrink-0 items-center justify-center rounded-xl text-base font-medium text-white"
      >
        {app.name.charAt(0)}
      </span>
      <div className="min-w-0 flex-1">
        <h2 className="text-[17px] font-medium">{app.name}</h2>
        <p className="text-[15px] leading-snug text-muted">
          {connected ? (
            <span className="font-medium text-[#126e49]">
              <span aria-hidden>✓ </span>Connected
            </span>
          ) : status === "needs_reauth" ? (
            <span className="font-medium text-danger">Needs reconnecting</span>
          ) : (
            app.oneLine
          )}
        </p>
      </div>
      {app.status === "soon" ? (
        <span className="shrink-0 rounded-full bg-mist px-2.5 py-1 text-xs font-medium text-muted">
          Coming soon
        </span>
      ) : connected ? null : (
        <a
          href={`/api/apps/connect?app=${app.id}`}
          className="inline-flex min-h-11 shrink-0 items-center rounded-lg border border-line bg-white px-4 text-base font-medium hover:bg-mist"
          aria-label={`${status === "needs_reauth" ? "Reconnect" : "Connect"} ${app.name}`}
        >
          {status === "needs_reauth" ? "Reconnect" : "Connect"}
        </a>
      )}
    </li>
  );
}
