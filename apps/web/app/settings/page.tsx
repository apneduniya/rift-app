import { MEMBER_COLOURS } from "@rift/db";
import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { Suspense } from "react";
import { listApprovals } from "@/lib/activity";
import type { Provider } from "@/lib/box";
import { listPlans, myPlans, planName } from "@/lib/connections";
import { requireMember } from "@/lib/dal";
import { db } from "@/lib/db";
import { mayConnectOwnPlan } from "@/lib/onboarding";
import { getSettings } from "@/lib/settings";
import { AppNav } from "../_components/app-nav";
import {
  buttonClass,
  Group,
  Lead,
  Loading,
  LogoTile,
  Notice,
  Screen,
  Title,
} from "../_components/ui";
import { SignOut } from "../start/_components/signout";
import { choosePreferredPlan } from "./actions";
import { SettingsPlanRow } from "./plan-rows";
import { SettingsForm } from "./settings-form";

export const metadata: Metadata = { title: "Settings" };

/**
 * Settings (MVP scope Part 6 C): personality, colour, the daily summary (on/off, time, less),
 * quiet hours, the connected AI plan (no model picker: Otie picks; any member can connect a plan of
 * their own, or a second one, and pick which one Otie uses first, ADR-0005), the email backup choice, and
 * leaving the family (its own confirm screen, /settings/leave; ADR-0021 as built).
 */
export default function SettingsPage(props: PageProps<"/settings">) {
  return (
    <Suspense fallback={<Loading />}>
      <Settings {...props} />
    </Suspense>
  );
}

const PROVIDERS: Array<{ id: Provider; product: string; logo: [string, number, number] }> = [
  { id: "claude", product: "Claude", logo: ["/logos/anthropic-symbol.svg", 22, 15] },
  { id: "codex", product: "ChatGPT", logo: ["/logos/openai-blossom.svg", 40, 40] },
];

async function Settings({ searchParams }: PageProps<"/settings">) {
  const p = await requireMember();
  const [settings, plans, mine, { pending }] = await Promise.all([
    getSettings(db(), p.userId),
    listPlans(db(), p.userId),
    myPlans(db(), p.userId),
    listApprovals(db(), p.userId, new Date()),
  ]);
  // Any member can add the provider they don't have yet, or sign a signed-out plan back in.
  const canAdd = mayConnectOwnPlan(p.role);
  const ownConnected = mine.filter((m) => m.status === "connected");
  const sp = await searchParams;
  const ineligible = typeof sp["ineligible"] === "string" ? sp["provider"] : null;
  return (
    <Screen header={<SignOut />}>
      <AppNav current="settings" pending={pending.length} />
      <Title>Settings</Title>
      <Lead>Your own choices. Nobody else in the family sees or changes them.</Lead>
      {settings ? (
        <SettingsForm
          styles={settings.styles}
          colours={MEMBER_COLOURS.map((id) => ({ id, taken: settings.takenColours.includes(id) }))}
          defaults={settings}
          timeZone={settings.timeZone}
        />
      ) : (
        <Notice className="mt-8">You&rsquo;re not in a family yet.</Notice>
      )}

      <h2 className="mt-10 text-[17px] font-semibold">AI plan</h2>
      <Group className="mt-3">
        <div className="p-4 text-[15px]">
          {plans.length > 0
            ? plans
                .map((pl) => `${planName(pl)}${pl.own ? "" : " (shared by your family)"}`)
                .join(", ")
            : "No plan connected."}
          <p className="mt-1 text-[14px] text-muted">
            Otie picks the model for each task. Manage sharing on{" "}
            <Link href="/connections" className="font-medium text-ink underline underline-offset-4">
              Connections
            </Link>
            .
          </p>
        </div>
        {canAdd &&
          PROVIDERS.filter(
            (pr) => !mine.some((m) => m.provider === pr.id && m.status === "connected"),
          ).map((pr) => {
            const signedOut = mine.some((m) => m.provider === pr.id && m.status === "signed_out");
            return (
              <section key={pr.id} aria-labelledby={`add-${pr.id}`} className="p-4">
                <SettingsPlanRow provider={pr.id}>
                  <LogoTile>
                    <Image src={pr.logo[0]} alt="" width={pr.logo[1]} height={pr.logo[2]} />
                  </LogoTile>
                  <div className="min-w-0 flex-1">
                    <h3 id={`add-${pr.id}`}>
                      <span className="block text-base leading-snug font-medium">
                        {signedOut ? `${pr.product}: signed out` : `Add ${pr.product}`}
                      </span>{" "}
                      <span className="block text-[14px] leading-snug text-muted">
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
          <form action={choosePreferredPlan} className="p-4">
            <fieldset>
              <legend className="text-base font-medium">Otie uses first</legend>
              <p className="mt-0.5 text-[14px] text-muted">
                If it&rsquo;s signed out or at its limit, Otie uses the other one.
              </p>
              <div className="mt-3 flex flex-wrap gap-4">
                {ownConnected.map((m) => (
                  <label key={m.id} className="flex items-center gap-2 text-[15px]">
                    <input
                      type="radio"
                      name="provider"
                      value={m.provider}
                      defaultChecked={m.first}
                    />
                    {planName(m)}
                  </label>
                ))}
              </div>
            </fieldset>
            <button type="submit" className={`${buttonClass.small} mt-3`}>
              Save choice
            </button>
          </form>
        )}
      </Group>

      <h2 className="mt-10 text-[17px] font-semibold">Leave the family</h2>
      <p className="mt-2 text-[15px] leading-relaxed text-muted">
        Your own accounts stay yours. The next screen says exactly what happens before anything
        changes.
      </p>
      <Link href="/settings/leave" className={`${buttonClass.secondary} mt-3`}>
        Leave the family
      </Link>

      <p className="mt-8 text-[14px] text-muted">
        Sign-in, signing out everywhere and downloading your data are on{" "}
        <Link href="/account" className="font-medium text-ink underline underline-offset-4">
          Your account
        </Link>
        .
      </p>
    </Screen>
  );
}
