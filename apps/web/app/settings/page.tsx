import { MEMBER_COLOURS } from "@rift/db";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { listApprovals } from "@/lib/activity";
import { listPlans, planName } from "@/lib/connections";
import { requireMember } from "@/lib/dal";
import { db } from "@/lib/db";
import { getSettings } from "@/lib/settings";
import { AppNav } from "../_components/app-nav";
import { buttonClass, Group, Lead, Loading, Notice, Screen, Title } from "../_components/ui";
import { SignOut } from "../start/_components/signout";
import { SettingsForm } from "./settings-form";

export const metadata: Metadata = { title: "Settings" };

/**
 * Settings (MVP scope Part 6 C): personality, colour, the daily summary (on/off, time, less),
 * quiet hours, the connected AI plan (no model picker: Otie picks), the email backup choice, and
 * leaving the family (not offered yet: it needs a database function that hands over or removes
 * what the person shares, ADR-0021 follow-up).
 */
export default function SettingsPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Settings />
    </Suspense>
  );
}

async function Settings() {
  const p = await requireMember();
  const [settings, plans, { pending }] = await Promise.all([
    getSettings(db(), p.userId),
    listPlans(db(), p.userId),
    listApprovals(db(), p.userId, new Date()),
  ]);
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
            Otie picks the model for each task. Manage your plan on{" "}
            <Link href="/connections" className="font-medium text-ink underline underline-offset-4">
              Connections
            </Link>
            .
          </p>
        </div>
      </Group>

      <h2 className="mt-10 text-[17px] font-semibold">Leave the family</h2>
      <p className="mt-2 text-[15px] leading-relaxed text-muted">
        Not available yet. Ask the family&rsquo;s admin to remove you on{" "}
        <Link href="/family" className="font-medium text-ink underline underline-offset-4">
          Family and access
        </Link>
        .
      </p>
      <button type="button" disabled className={`${buttonClass.secondary} mt-3`}>
        Leave the family
      </button>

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
