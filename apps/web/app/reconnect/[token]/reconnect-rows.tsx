"use client";

import type { ReactNode } from "react";
import { useMemo } from "react";
import type { Provider } from "@/lib/box";
import type { StartResult } from "@/lib/plan";
import { PlanConnect, type PlanConnectActions } from "../../onboarding/ai/plan-connect";

/** The onboarding sign-in rows, driven by Server Actions bound to the chat link. */
export function ReconnectRow({
  token,
  provider,
  start,
  submitCode,
  status,
  children,
}: {
  token: string;
  provider: Provider;
  start: (provider: Provider) => Promise<StartResult>;
  submitCode: (code: FormDataEntryValue | null) => Promise<{ ok: boolean }>;
  status: (provider: Provider) => Promise<{ kind: string; planType?: string }>;
  children: ReactNode;
}) {
  const actions = useMemo<PlanConnectActions>(
    () => ({
      start,
      submitCode,
      status,
      ineligibleHref: (p, planType) =>
        `/reconnect/${token}?ineligible=${encodeURIComponent(planType || "free")}&provider=${p}`,
    }),
    [start, submitCode, status, token],
  );
  return (
    <PlanConnect provider={provider} actions={actions}>
      {children}
    </PlanConnect>
  );
}
