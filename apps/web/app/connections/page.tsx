import { Gauge, MessageCircle, ShieldCheck, Sparkles } from "lucide-react";
import type { Metadata } from "next";
import Image from "next/image";
import { Suspense } from "react";
import { listApprovals } from "@/lib/activity";
import { APP_CATALOG, CONNECTABLE_TOOLKITS } from "@/lib/apps";
import { type Connection, listConnections, listPlans, planName } from "@/lib/connections";
import { connector } from "@/lib/connector";
import { requireMember } from "@/lib/dal";
import { db } from "@/lib/db";
import { maySharePlan, syncAppStatuses } from "@/lib/onboarding";
import { AppNav } from "../_components/app-nav";
import {
  buttonClass,
  Group,
  Lead,
  Loading,
  LogoTile,
  Notice,
  Screen,
  StatusChip,
  Title,
} from "../_components/ui";
import { SignOut } from "../start/_components/signout";
import { ConnectionRow, PlanShareToggle } from "./rows";

export const metadata: Metadata = { title: "Connections" };

const ADD = [
  { app: "gmail", label: "Gmail", provider: "Google" },
  { app: "google-calendar", label: "Google Calendar", provider: "Google" },
  { app: "outlook", label: "Outlook mail and calendar", provider: "Microsoft" },
] as const;

/**
 * Connections (MVP scope Part 6 C, flow E7; reuses the demo's connections screen): the person's
 * mail and calendar accounts with status, what the family sees, reconnect and remove (with a
 * confirm screen); their WhatsApp link; and the AI plan their turns run on, own or shared, with
 * "share with my family" for the admin and co-admin. How much of the plan is left (flow E4) needs
 * the CLIs' rate-limit numbers stored first, so it isn't shown yet.
 */
export default function ConnectionsPage({ searchParams }: PageProps<"/connections">) {
  return (
    <Suspense fallback={<Loading />}>
      <Connections searchParams={searchParams} />
    </Suspense>
  );
}

async function Connections({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const p = await requireMember();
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
  const [plans, { pending }] = await Promise.all([
    listPlans(db(), p.userId),
    listApprovals(db(), p.userId, new Date()),
  ]);
  const sp = await searchParams;
  const removed = typeof sp["removed"] === "string" ? sp["removed"] : null;
  const failedApp = APP_CATALOG.find((a) => a.id === sp["app"])?.name ?? "That account";
  const notice =
    sp["error"] === "remove"
      ? "Part of that account couldn't be removed. Try again in a few minutes."
      : sp["error"] === "cancelled"
        ? `${failedApp} didn't connect. Try again.`
        : sp["error"] === "unavailable"
          ? `We couldn't reach ${failedApp} right now. Try again in a few minutes.`
          : null;
  const canShare = maySharePlan(p.role);

  return (
    <Screen header={<SignOut />}>
      <AppNav current="connections" pending={pending.length} />
      <Title>Connections</Title>
      <Lead>
        Your accounts and links. Each person connects their own; nobody else can see them.
      </Lead>
      {removed && (
        <Notice tone="info" className="mt-6">
          Removed {removed}. Otie stopped reading it.
        </Notice>
      )}
      {notice && <Notice className="mt-6">{notice}</Notice>}

      <h2 className="mt-8 text-[17px] font-semibold">Mail and calendars</h2>
      {connections.length === 0 ? (
        <p className="mt-2 text-[15px] text-muted">No accounts connected.</p>
      ) : (
        <Group as="ul" className="mt-3">
          {connections.map((c) => (
            <ConnectionRow
              key={c.account}
              account={c.account}
              apps={c.apps.map((a) => a.name).join(" · ")}
              status={c.status}
              sharing={c.sharing}
              reconnect={
                APP_CATALOG.find(
                  (x) =>
                    x.toolkit === (c.apps.find((a) => a.status !== "ok") ?? c.apps[0])?.toolkit,
                )?.id ?? "gmail"
              }
            />
          ))}
        </Group>
      )}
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
                href={`/api/apps/connect?app=${a.app}&another=1`}
                className={buttonClass.small}
                aria-label={`Add ${a.label}`}
              >
                Add
              </a>
            </li>
          );
        })}
      </Group>

      <h2 className="mt-8 text-[17px] font-semibold">WhatsApp</h2>
      <Group className="mt-3">
        <div className="flex items-center gap-3 p-4">
          <MessageCircle aria-hidden className="size-5 shrink-0 text-accent" />
          <p className="min-w-0 flex-1 text-[15px]">Your chat with Otie</p>
          {p.whatsappLinked ? (
            <StatusChip>Linked</StatusChip>
          ) : (
            <StatusChip tone="warn">Not linked</StatusChip>
          )}
        </div>
      </Group>

      <h2 className="mt-8 text-[17px] font-semibold">AI plan</h2>
      {plans.length === 0 ? (
        <Notice className="mt-3">
          No AI plan is connected, so Otie can&rsquo;t answer. Message Otie and it sends you a link
          to reconnect.
        </Notice>
      ) : (
        <Group as="ul" className="mt-3">
          {plans.map((plan) => (
            <li key={plan.id} className="p-4">
              <div className="flex items-center gap-3">
                <Sparkles aria-hidden className="size-5 shrink-0 text-accent" />
                <div className="min-w-0 flex-1">
                  <p className="text-base leading-snug font-medium">{planName(plan)}</p>
                  <p className="text-[14px] text-muted">
                    {plan.own
                      ? plan.shared
                        ? "Yours, shared with your family"
                        : "Yours"
                      : "Shared by a parent in your family"}
                  </p>
                </div>
                <StatusChip>Connected</StatusChip>
              </div>
              {plan.own && canShare && (
                <PlanShareToggle planId={plan.id} shared={plan.shared} name={planName(plan)} />
              )}
            </li>
          ))}
        </Group>
      )}
      <p className="mt-3 flex items-start gap-2 text-[14px] leading-relaxed text-muted">
        <Gauge aria-hidden className="mt-0.5 size-4 shrink-0" />
        Otie picks the model for each task; you don&rsquo;t need to change anything. How much of
        your plan is left will show here soon.
      </p>

      <p className="mt-8 flex items-start gap-2 text-[14px] leading-relaxed text-muted">
        <ShieldCheck aria-hidden className="mt-0.5 size-4 shrink-0" />
        Remove anything you connected at any time. Otie stops reading it straight away.
      </p>
    </Screen>
  );
}
