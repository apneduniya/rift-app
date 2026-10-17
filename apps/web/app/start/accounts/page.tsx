import { CalendarDays, Check, ShieldCheck } from "lucide-react";
import type { Metadata } from "next";
import Image from "next/image";
import { Suspense } from "react";
import { APP_CATALOG, appsFor, type CatalogApp, CONNECTABLE_TOOLKITS } from "@/lib/apps";
import { connector } from "@/lib/connector";
import { requireStep } from "@/lib/dal";
import { db } from "@/lib/db";
import {
  type AppRowStatus,
  getProgress,
  MAIL_CALENDAR_TOOLKITS,
  syncAppStatuses,
} from "@/lib/onboarding";
import { stepNumber } from "@/lib/steps";
import {
  actionsClass,
  buttonClass,
  Group,
  Lead,
  Loading,
  LogoTile,
  Notice,
  Screen,
  StatusChip,
  Title,
} from "../../_components/ui";
import { finishAccounts } from "../actions";

export const metadata: Metadata = { title: "Connect your mail and calendars" };

/**
 * Flow A step 3: the mail and calendar accounts Otie reads and writes, through Composio
 * (ADR-0019). Google and Microsoft, as many accounts as the person uses; at least one to continue.
 * Multi-account rows, per-account sharing and linking your own WhatsApp come with the connectors
 * work (feat/connectors-rw); this screen only uses the existing connect flow.
 */
export default function AccountsPage({ searchParams }: PageProps<"/start/accounts">) {
  return (
    <Suspense fallback={<Loading />}>
      <Accounts searchParams={searchParams} />
    </Suspense>
  );
}

async function Accounts({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const first = await requireStep("accounts");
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
  const failedApp = APP_CATALOG.find((a) => a.id === sp["app"])?.name ?? "That account";
  const notice =
    sp["error"] === "cancelled"
      ? `${failedApp} didn't connect. Try again.`
      : sp["error"] === "unavailable"
        ? `We couldn't reach ${failedApp} right now. Try again in a few minutes.`
        : sp["error"] === "none"
          ? "Connect at least one mail or calendar account to continue."
          : null;
  const apps = appsFor(progress.email).filter(
    (a) => a.toolkit && MAIL_CALENDAR_TOOLKITS.has(a.toolkit),
  );
  const anyConnected = apps.some((a) => a.toolkit && progress.apps[a.toolkit] === "ok");

  return (
    <Screen step={stepNumber(progress.role, "accounts")}>
      <Title>Connect your mail and calendars</Title>
      <Lead>
        Google and Microsoft, as many accounts as you use. Otie finds school dates, bills and
        bookings, and keeps the family&rsquo;s week up to date.
      </Lead>
      {notice && <Notice className="mt-6">{notice}</Notice>}
      <Group as="ul" className="mt-8">
        {apps.map((app) => (
          <AppRow
            key={app.id}
            app={app}
            status={app.toolkit ? (progress.apps[app.toolkit] ?? null) : null}
          />
        ))}
      </Group>
      <p className="mt-4 flex items-start gap-2 text-[14px] leading-relaxed text-muted">
        <ShieldCheck aria-hidden className="mt-0.5 size-4 shrink-0" />
        Otie reads and writes. It asks you before it sends mail outside the family, accepts an
        invite or pays. You sign in on each provider&rsquo;s own page.
      </p>
      <form action={finishAccounts} className="flex flex-1 flex-col">
        <div className={actionsClass}>
          <button className={buttonClass.primary} disabled={!anyConnected}>
            Continue
          </button>
          {!anyConnected && (
            <p className="mt-2 text-center text-[13px] text-muted">
              Connect at least one to continue.
            </p>
          )}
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
      {connected ? (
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
