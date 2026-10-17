import { ShieldCheck } from "lucide-react";
import type { Metadata } from "next";
import Image from "next/image";
import { Suspense } from "react";
import { APP_CATALOG, CONNECTABLE_TOOLKITS } from "@/lib/apps";
import { type Connection, listConnections } from "@/lib/connections";
import { connector } from "@/lib/connector";
import { requireStep } from "@/lib/dal";
import { db } from "@/lib/db";
import { syncAppStatuses } from "@/lib/onboarding";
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
  Title,
} from "../../_components/ui";
import { finishAccounts } from "../actions";
import { AccountRow } from "./account-row";

export const metadata: Metadata = { title: "Connect your mail and calendars" };

/** The ways to add an account here: Google (Gmail + Calendar) and Microsoft (Outlook). */
const ADD = [
  { app: "gmail", label: "Gmail", provider: "Google" },
  { app: "google-calendar", label: "Google Calendar", provider: "Google" },
  { app: "outlook", label: "Outlook mail and calendar", provider: "Microsoft" },
] as const;

/**
 * Flow A step 3: the mail and calendar accounts Otie reads and writes, through Composio
 * (ADR-0019), using the Connections data (lib/connections.ts): one row per address with its
 * apps, status and what the family sees ("family items" or "busy or free only"). Google and
 * Microsoft, as many accounts as the person uses; at least one to continue. Linking your own
 * WhatsApp and picking groups comes later.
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
  const p = await requireStep("accounts");
  // Show Composio's current view (connected / needs reconnecting); best effort.
  let connections: Connection[] = [];
  try {
    await syncAppStatuses(
      db(),
      p.userId,
      await connector().statuses(p.userId),
      CONNECTABLE_TOOLKITS,
    );
    connections = await listConnections(db(), connector(), p.userId);
  } catch {
    // Composio unreachable: show what we last knew.
  }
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
  const anyConnected = connections.some((c) => c.status === "ok");

  return (
    <Screen step={stepNumber(p.role, "accounts")}>
      <Title>Connect your mail and calendars</Title>
      <Lead>
        Google and Microsoft, as many accounts as you use. Otie finds school dates, bills and
        bookings, and keeps the family&rsquo;s week up to date.
      </Lead>
      {notice && <Notice className="mt-6">{notice}</Notice>}
      {connections.length > 0 && (
        <Group as="ul" className="mt-8">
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
        </Group>
      )}
      <h2 className="mt-8 text-[15px] font-medium">
        {connections.length > 0 ? "Add another account" : "Add an account"}
      </h2>
      <Group as="ul" className="mt-3">
        {ADD.map((a) => {
          const app = APP_CATALOG.find((x) => x.id === a.app);
          return (
            <li key={a.app} className="flex items-center gap-3 p-4">
              <LogoTile>
                {app?.logo && <Image src={app.logo} alt="" width={24} height={24} />}
              </LogoTile>
              <div className="min-w-0 flex-1">
                <p className="text-base leading-snug font-medium">{a.label}</p>
                <p className="text-[14px] text-muted">{a.provider}</p>
              </div>
              <a
                href={`/api/apps/connect?app=${a.app}${connections.length > 0 ? "&another=1" : ""}`}
                className={buttonClass.small}
                aria-label={`Add ${a.label}`}
              >
                Add
              </a>
            </li>
          );
        })}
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
