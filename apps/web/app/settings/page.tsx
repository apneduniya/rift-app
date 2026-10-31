import { MEMBER_COLOURS } from "@rift/db";
import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { Suspense } from "react";
import type { Provider } from "@/lib/box";
import { listPlans, myPlans, planName } from "@/lib/connections";
import { requireMember } from "@/lib/dal";
import { db } from "@/lib/db";
import { mayConnectOwnPlan } from "@/lib/onboarding";
import { getSettings } from "@/lib/settings";
import { loadShell } from "@/lib/shell";
import { STYLE_COPY } from "@/lib/style";
import { AppShell } from "../_components/app-shell";
import { SetRow } from "../_components/controls";
import { talkPose } from "../_components/otie";
import { PageHead } from "../_components/page-head";
import { buttonClass, Card, EmptyState, LogoTile, Notice, Skeleton } from "../_components/ui";
import { choosePreferredPlan } from "./actions";
import { SettingsPlanRow } from "./plan-rows";
import { SettingsForm } from "./settings-form";

export const metadata: Metadata = { title: "Settings" };

/**
 * Settings (MVP scope Part 6 C; integration doc §4.9, WP4) in the approved UI: personality,
 * colour, the daily summary (on/off, time, how much), quiet hours, the email backup choice, the AI
 * plan (no model picker: Otie picks; any member can connect a plan of their own, or a second one,
 * and pick which one Otie uses first, ADR-0005), and leaving the family (its own confirm page,
 * /settings/leave; ADR-0021 as built). Otie wears the outfit of the chosen style and says its
 * sample line.
 *
 * Not built, so not shown (§5): "Delete my account and data" (C11). Your account (sign out
 * everywhere, download your data) is linked instead.
 */
export default function SettingsPage(props: PageProps<"/settings">) {
  return (
    <Suspense fallback={<SettingsLoading />}>
      <Settings {...props} />
    </Suspense>
  );
}

function SettingsLoading() {
  return (
    <div className="mx-auto max-w-[1100px] px-6 pt-16" aria-busy="true">
      <span className="sr-only">Loading…</span>
      <Skeleton className="h-14 w-1/2" />
      <div className="mt-12 grid gap-6 md:grid-cols-2">
        <Skeleton className="h-72 w-full rounded-card" />
        <Skeleton className="h-72 w-full rounded-card" />
      </div>
    </div>
  );
}

const PROVIDERS: Array<{ id: Provider; product: string; logo: [string, number, number] }> = [
  { id: "claude", product: "Claude", logo: ["/logos/anthropic-symbol.svg", 22, 15] },
  { id: "codex", product: "ChatGPT", logo: ["/logos/openai-blossom.svg", 40, 40] },
];

async function Settings({ searchParams }: PageProps<"/settings">) {
  const p = await requireMember();
  const [settings, plans, mine, shell, sp] = await Promise.all([
    getSettings(db(), p.userId),
    listPlans(db(), p.userId),
    myPlans(db(), p.userId),
    loadShell(db(), p, new Date()),
    searchParams,
  ]);
  // Any member can add the provider they don't have yet, or sign a signed-out plan back in.
  const canAdd = mayConnectOwnPlan(p.role);
  const ownConnected = mine.filter((m) => m.status === "connected");
  const ineligible = typeof sp["ineligible"] === "string" ? sp["provider"] : null;
  const first = p.displayName?.split(" ")[0];
  const style = settings?.style ?? p.member?.style ?? null;

  const plan = (
    <Card id="ai-plan" title="AI plan">
      {plans.length === 0 ? (
        <SetRow title="No plan connected" sub="Otie picks the model for each task." />
      ) : (
        plans.map((pl) => (
          <SetRow
            key={pl.id}
            title={planName(pl)}
            sub={pl.own ? "Yours. Otie picks the model for each task." : "Shared by your family."}
          >
            <Link href="/connections#plan" className={buttonClass.small}>
              Manage
            </Link>
          </SetRow>
        ))
      )}
      {canAdd &&
        PROVIDERS.filter(
          (pr) => !mine.some((m) => m.provider === pr.id && m.status === "connected"),
        ).map((pr) => {
          const signedOut = mine.some((m) => m.provider === pr.id && m.status === "signed_out");
          return (
            <section
              key={pr.id}
              aria-labelledby={`add-${pr.id}`}
              className="border-t border-line/70 py-3.5"
            >
              <SettingsPlanRow provider={pr.id}>
                <LogoTile>
                  <Image src={pr.logo[0]} alt="" width={pr.logo[1]} height={pr.logo[2]} />
                </LogoTile>
                <div className="min-w-0 flex-[1_1_150px]">
                  <h3 id={`add-${pr.id}`}>
                    <span className="block font-semibold">
                      {signedOut ? `${pr.product}: signed out` : `Add ${pr.product}`}
                    </span>{" "}
                    <span className="block text-[13px] text-muted">
                      {signedOut
                        ? "Sign in again so Otie can use it."
                        : `Connect your own ${pr.product} plan. Otie uses it for you, and it isn't shared.`}
                    </span>
                  </h3>
                </div>
              </SettingsPlanRow>
              {ineligible === pr.id && (
                <Notice role="alert" className="mt-4">
                  That account is on a free plan. Otie needs a paid {pr.product} plan.
                </Notice>
              )}
            </section>
          );
        })}
      {ownConnected.length > 1 && (
        <form action={choosePreferredPlan} className="border-t border-line/70 pt-3.5">
          <fieldset>
            <legend className="font-semibold">Otie uses first</legend>
            <p className="text-[13px] text-muted">
              If it&rsquo;s signed out or at its limit, Otie uses the other one.
            </p>
            <div className="mt-3 flex flex-wrap gap-4">
              {ownConnected.map((m) => (
                <label key={m.id} className="flex min-h-11 items-center gap-2 text-[15px]">
                  <input
                    type="radio"
                    name="provider"
                    value={m.provider}
                    defaultChecked={m.first}
                    className="size-4 accent-[var(--color-focus)]"
                  />
                  {planName(m)}
                </label>
              ))}
            </div>
          </fieldset>
          <button type="submit" className={`${buttonClass.small} mt-2`}>
            Save choice
          </button>
        </form>
      )}
    </Card>
  );

  const account = (
    <Card id="leave" title="Leave and your account">
      <SetRow
        title="Leave the family"
        sub="Your own chat and accounts stay yours. The next screen says exactly what happens."
      >
        <Link href="/settings/leave" className={`${buttonClass.small} text-danger!`}>
          Leave
        </Link>
      </SetRow>
      <SetRow
        title="Your account"
        sub="Your name, how you sign in, sign out everywhere, download your data."
      >
        <Link href="/account" className={buttonClass.small}>
          Open
        </Link>
      </SetRow>
    </Card>
  );

  return (
    <AppShell shell={shell} current="settings">
      <PageHead
        title="Settings"
        sub={`Just for you${first ? `, ${first}` : ""}. The family doesn’t see these.`}
        pose={talkPose(style)}
        line={style ? `I talk to you like this: ${STYLE_COPY[style].line}` : null}
      />
      <div className="otie-page">
        {settings ? (
          <SettingsForm
            styles={settings.styles}
            recommended={settings.role === "child" ? "study_buddy" : "direct"}
            colours={MEMBER_COLOURS.map((id) => ({
              id,
              taken: settings.takenColours.includes(id),
            }))}
            defaults={settings}
            timeZone={settings.timeZone}
            plan={plan}
            account={account}
          />
        ) : (
          <Card>
            <EmptyState title="You’re not in a family yet." />
          </Card>
        )}
      </div>
    </AppShell>
  );
}
