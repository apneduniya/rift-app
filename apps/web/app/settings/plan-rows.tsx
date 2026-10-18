"use client";

import type { ReactNode } from "react";
import type { Provider } from "@/lib/box";
import { PlanConnect, type PlanConnectActions } from "../start/ai/plan-connect";
import { settingsPlanCode, settingsPlanStart, settingsPlanStatus } from "./actions";

const SETTINGS: PlanConnectActions = {
  start: (provider) => settingsPlanStart(provider),
  submitCode: (code) => settingsPlanCode(code),
  status: (provider) => settingsPlanStatus(provider),
  ineligibleHref: (provider, planType) =>
    `/settings?ineligible=${encodeURIComponent(planType || "free")}&provider=${provider}`,
};

/** The onboarding sign-in row, for adding (or signing back in to) a plan from Settings. */
export function SettingsPlanRow({
  provider,
  children,
}: {
  provider: Provider;
  children: ReactNode;
}) {
  return (
    <PlanConnect provider={provider} actions={SETTINGS}>
      {children}
    </PlanConnect>
  );
}
