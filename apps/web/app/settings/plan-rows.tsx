"use client";

import type { ReactNode } from "react";
import type { Provider } from "@/lib/box";
import { PlanConnect, type PlanConnectActions } from "../start/ai/plan-connect";
import { settingsPlanCode, settingsPlanStart, settingsPlanStatus } from "./actions";

const actionsFor = (back: "/settings" | "/connections"): PlanConnectActions => ({
  start: (provider) => settingsPlanStart(provider),
  submitCode: (code) => settingsPlanCode(code),
  status: (provider) => settingsPlanStatus(provider),
  ineligibleHref: (provider, planType) =>
    `${back}?ineligible=${encodeURIComponent(planType || "free")}&provider=${provider}`,
});

const SETTINGS = actionsFor("/settings");
const CONNECTIONS = actionsFor("/connections");

/**
 * The onboarding sign-in row, for adding (or signing back in to) a plan after sign-up: from
 * Settings, or "Sign in again" on Connections (`back`: where a free-plan refusal lands).
 */
export function SettingsPlanRow({
  provider,
  back = "/settings",
  children,
}: {
  provider: Provider;
  back?: "/settings" | "/connections";
  children: ReactNode;
}) {
  return (
    <PlanConnect provider={provider} actions={back === "/connections" ? CONNECTIONS : SETTINGS}>
      {children}
    </PlanConnect>
  );
}
