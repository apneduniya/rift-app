import { Check, MessageCircle, Plus, TriangleAlert } from "lucide-react";
import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { Suspense } from "react";
import { userTimeZone } from "@/lib/activity";
import { APP_CATALOG, CONNECTABLE_TOOLKITS } from "@/lib/apps";
import type { Provider } from "@/lib/box";
import {
  type Connection,
  listConnections,
  listPlans,
  myPlans,
  planName,
  myWhatsApp,
} from "@/lib/connections";
import { connector } from "@/lib/connector";
import { requireMember } from "@/lib/dal";
import { db } from "@/lib/db";
import { mayConnectOwnPlan, maySharePlan, syncAppStatuses } from "@/lib/onboarding";
import { loadOwnWhatsApp, ownWhatsAppShown } from "@/lib/own-whatsapp";
import { loadShell } from "@/lib/shell";
import { formatWhen } from "@/lib/when";
import { AppShell } from "../_components/app-shell";
import { Drawer } from "../_components/drawer";
import { say } from "../_components/otie";
import { PageHead } from "../_components/page-head";
import {
  Banner,
  buttonClass,
  Card,
  LogoTile,
  Notice,
  Skeleton,
  StatusChip,
} from "../_components/ui";
import { SettingsPlanRow } from "../settings/plan-rows";
import { GroupPicker, GroupPickerFooter, OwnWhatsApp } from "./own-whatsapp";
import { ConnectionRow, PlanShareToggle } from "./rows";

export const metadata: Metadata = { title: "Connections" };

const ADD = [
  { app: "gmail", label: "Gmail" },
  { app: "google-calendar", label: "Google Calendar" },
  { app: "outlook", label: "Outlook mail and calendar" },
] as const;

const PROVIDERS: Array<{ id: Provider; product: string; logo: [string, number, number] }> = [
  { id: "claude", product: "Claude", logo: ["/logos/anthropic-symbol.svg", 22, 15] },
  { id: "codex", product: "ChatGPT", logo: ["/logos/openai-blossom.svg", 40, 40] },
];

/**
 * Connections (MVP scope Part 6 C, flow E7; integration doc §4.5, WP4) in the approved UI: the
 * person's mail and calendar accounts with status, what the family sees, reconnect and remove
 * (with a confirm page); the AI plan their turns run on, own or shared, with "Sign in again" for
 * a signed-out plan of theirs and the time a plan at its limit is back; their WhatsApp number
 * (last 4 digits only); and, for parents, linked WhatsApp (ADR-0030, N8): link any phone they
 * have in hand read-only (theirs, a child's, someone else's; as many as they like), pick the
 * groups Otie may read on each (`?groups=<phone id>`, N9), unlink, and delete what was saved. A
 * child's phone shows for both parents. Someone who is no longer a parent still sees their old
 * phones to delete what was saved.
 *
 * Not built, so not shown (§5): how much of a plan is used (C8), other members' plans and
 * "Remind" (C9).
 */
export default function ConnectionsPage(props: PageProps<"/connections">) {
  return (
    <Suspense fallback={<ConnectionsLoading />}>
      <Connections {...props} />
    </Suspense>
  );
}

function ConnectionsLoading() {
  return (
    <div className="mx-auto max-w-[1100px] px-6 pt-16" aria-busy="true">
      <span className="sr-only">Checking your connections…</span>
      <Skeleton className="h-14 w-2/3" />
      <div className="mt-12 grid gap-6 md:grid-cols-2">
        <Skeleton className="h-64 w-full rounded-card" />
        <Skeleton className="h-64 w-full rounded-card" />
      </div>
    </div>
  );
}

async function Connections({ searchParams }: PageProps<"/connections">) {
  const p = await requireMember();
  const now = new Date();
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
  const [plans, mine, wa, timeZone, shell, sp, own] = await Promise.all([
    listPlans(db(), p.userId),
    myPlans(db(), p.userId),
    myWhatsApp(db(), p.userId),
    userTimeZone(db(), p.userId),
    loadShell(db(), p, now),
    searchParams,
    // Everyone: parents link; anyone who once did keeps a delete-only view of it.
    loadOwnWhatsApp(db(), p.userId),
  ]);
  const ownShown = ownWhatsAppShown(own);
  const pickFor =
    typeof sp["groups"] === "string" && ownShown
      ? (ownShown.phones.find((ph) => ph.id === sp["groups"]) ?? null)
      : null;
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
  const ineligible = typeof sp["ineligible"] === "string" ? sp["provider"] : null;
  const canShare = maySharePlan(p.role);
  const canAdd = mayConnectOwnPlan(p.role);
  const signedOut = PROVIDERS.filter((pr) =>
    mine.some((m) => m.provider === pr.id && m.status === "signed_out"),
  ).filter((pr) => !mine.some((m) => m.provider === pr.id && m.status === "connected"));
  const missing = PROVIDERS.filter((pr) => !mine.some((m) => m.provider === pr.id));
  const attention = connections.filter((c) => c.status !== "ok").length + signedOut.length;
  const style = p.member?.style;

  return (
    <AppShell shell={shell} current="connections">
      <PageHead
        title="Connections"
        sub="Your mail and calendars, your AI plan and your WhatsApp. Each person connects their own; nobody else can see them."
        pose="mail"
        line={
          attention
            ? say(style, {
                direct: attention === 1 ? "One account needs you." : `${attention} need you.`,
                warm:
                  attention === 1
                    ? "One of your accounts needs you to sign in again. The rest are fine."
                    : `${attention} of your accounts need you to sign in again.`,
                playful: "Something wants a fresh sign-in.",
              })
            : connections.length === 0 && mine.length === 0
              ? say(style, {
                  direct: "Nothing connected yet.",
                  warm: "Nothing is connected yet. Add your mail or calendar when you're ready.",
                  playful: "Nothing plugged in yet.",
                })
              : say(style, {
                  direct: "All connected.",
                  warm: "Everything is connected and working.",
                  playful: "All plugged in.",
                })
        }
      />
      <div className="otie-page">
        {removed || notice ? (
          <div className="mb-6 space-y-3">
            {removed ? (
              <Banner tone="sky" title={`Removed ${removed}. Otie stopped reading it.`} />
            ) : null}
            {notice ? <Banner title={notice} /> : null}
          </div>
        ) : null}
        <div className="otie-cols otie-in">
          <div className="otie-stack">
            <Card
              id="accounts"
              title="Mail and calendars"
              meta="Asks before sending outside the family"
            >
              {connections.length === 0 ? (
                <p className="text-ink-2">No accounts connected.</p>
              ) : (
                <ul>
                  {connections.map((c) => (
                    <ConnectionRow
                      key={c.account}
                      account={c.account}
                      provider={c.provider}
                      apps={c.apps.map((a) => a.name).join(" · ")}
                      status={c.status}
                      sharing={c.sharing}
                      reconnect={
                        APP_CATALOG.find(
                          (x) =>
                            x.toolkit ===
                            (c.apps.find((a) => a.status !== "ok") ?? c.apps[0])?.toolkit,
                        )?.id ?? "gmail"
                      }
                    />
                  ))}
                </ul>
              )}
              <div className="mt-4 flex flex-wrap gap-2.5">
                {ADD.map((a) => (
                  <a
                    key={a.app}
                    href={`/api/apps/connect?app=${a.app}&another=1`}
                    className={buttonClass.small}
                    aria-label={`Add ${a.label}`}
                  >
                    <Plus aria-hidden className="size-4" />
                    Add {a.label}
                  </a>
                ))}
              </div>
              <p className="mt-4 text-[13px] text-muted">
                Remove anything you connected at any time. Otie stops reading it straight away.
              </p>
            </Card>
          </div>

          <div className="otie-stack">
            <Card id="plan" title="Your AI plan">
              {ineligible ? (
                <Notice role="alert" className="mb-4">
                  That account is on a free plan. Otie needs a paid{" "}
                  {PROVIDERS.find((pr) => pr.id === ineligible)?.product ?? "Claude or ChatGPT"}{" "}
                  plan.
                </Notice>
              ) : null}
              {plans.length === 0 && signedOut.length === 0 ? (
                <Notice>
                  No AI plan is connected, so Otie can&rsquo;t answer. Message Otie and it sends you
                  a link to reconnect.
                </Notice>
              ) : null}
              <div className="space-y-5">
                {plans.map((plan) => (
                  <div key={plan.id} className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <span className="font-serif text-[34px] leading-none">{planName(plan)}</span>
                      {plan.limitedUntil ? (
                        <StatusChip tone="warn">At its limit</StatusChip>
                      ) : (
                        <StatusChip tone="ok">
                          <Check aria-hidden className="size-3.5" strokeWidth={2.5} />
                          Connected
                        </StatusChip>
                      )}
                    </div>
                    <p className="text-[14px] text-ink-2">
                      {plan.own
                        ? plan.shared
                          ? "Yours, shared with your family."
                          : "Yours."
                        : "Shared by a parent in your family."}
                      {plan.limitedUntil
                        ? ` It hit its limit and is back ${formatWhen(plan.limitedUntil, timeZone, now)}.`
                        : ""}
                    </p>
                    {plan.own && canShare ? (
                      <PlanShareToggle
                        planId={plan.id}
                        shared={plan.shared}
                        name={planName(plan)}
                      />
                    ) : null}
                  </div>
                ))}
                {signedOut.map((pr) => (
                  <section key={pr.id} aria-labelledby={`signin-${pr.id}`}>
                    <SettingsPlanRow provider={pr.id} back="/connections">
                      <LogoTile>
                        <Image src={pr.logo[0]} alt="" width={pr.logo[1]} height={pr.logo[2]} />
                      </LogoTile>
                      <div className="min-w-0 flex-[1_1_150px]">
                        <h3 id={`signin-${pr.id}`}>
                          <span className="block font-semibold">{pr.product}: signed out</span>{" "}
                          <span className="block text-[13px] text-muted">
                            Sign in again so Otie can use it.
                          </span>
                        </h3>
                      </div>
                    </SettingsPlanRow>
                  </section>
                ))}
              </div>
              <p className="mt-5 text-[13px] text-muted">
                Otie picks the model for each task. There is nothing to choose.
                {canAdd && missing.length > 0 ? (
                  <>
                    {" "}
                    <Link href="/settings#ai-plan" className={buttonClass.link}>
                      Add {missing.map((m) => m.product).join(" or ")} in Settings
                    </Link>
                  </>
                ) : null}
              </p>
            </Card>

            <Card id="whatsapp" title="WhatsApp">
              <div className="grid grid-cols-[44px_minmax(0,1fr)_auto] items-center gap-x-3.5 gap-y-1">
                <span
                  aria-hidden
                  className="row-span-2 grid size-11 place-items-center rounded-[12px] bg-[#efede8] text-ink-2"
                >
                  <MessageCircle className="size-5" strokeWidth={1.8} />
                </span>
                <p className="min-w-0 font-semibold">
                  {wa ? `Your number, ending ${wa.last4}` : "Your chat with Otie"}
                </p>
                <span className="otie-row-end justify-self-end">
                  {p.whatsappLinked ? (
                    <StatusChip tone="ok">
                      <Check aria-hidden className="size-3.5" strokeWidth={2.5} />
                      Linked
                    </StatusChip>
                  ) : (
                    <StatusChip tone="warn">
                      <TriangleAlert aria-hidden className="size-3.5" />
                      Not linked
                    </StatusChip>
                  )}
                </span>
                <p className="col-span-2 col-start-2 text-[13px] text-muted">
                  {wa ? `Talks to Otie · since ${sinceDate(wa.since, timeZone)}` : "Talks to Otie"}
                </p>
              </div>
              {ownShown ? (
                <div className="mt-4 border-t border-line/70 pt-4">
                  <OwnWhatsApp initial={ownShown} timeZone={timeZone} />
                </div>
              ) : null}
            </Card>
          </div>
        </div>
      </div>
      {typeof sp["groups"] === "string" && ownShown ? (
        pickFor?.status === "linked" && ownShown.enabled && ownShown.canLink ? (
          <Drawer
            eyebrow={`WhatsApp · ${pickFor.title}`}
            title="Groups Otie may read"
            sub="Otie reads only these. It never posts in them."
            closeHref="/connections"
            footer={<GroupPickerFooter />}
          >
            <GroupPicker phoneId={pickFor.id} initial={pickFor.chats} />
          </Drawer>
        ) : (
          <Drawer eyebrow="WhatsApp" title="Groups Otie may read" closeHref="/connections">
            <p className="text-ink-2">
              {!ownShown.enabled
                ? "Reading linked WhatsApp is paused for now, so groups can't be picked."
                : !ownShown.canLink
                  ? "Only a parent can pick the groups Otie reads."
                  : "Link that phone first, then pick the groups Otie may read."}
            </p>
          </Drawer>
        )
      ) : null}
    </AppShell>
  );
}

function sinceDate(d: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone }).format(d);
}
