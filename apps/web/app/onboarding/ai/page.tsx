import type { Metadata } from "next";
import { Suspense } from "react";
import { planLabel, type Provider } from "@/lib/box";
import { config } from "@/lib/config";
import { requireStep } from "@/lib/dal";
import type { ConnectedPlan } from "@/lib/onboarding";
import { buttonClass, Footer, Lead, Loading, Screen, Small, Title } from "../../_components/ui";
import { finishPlan } from "../actions";
import { PlanConnect } from "./plan-connect";

export const metadata: Metadata = { title: "Connect your AI" };

const PROVIDERS: Array<{ id: Provider; company: string; product: string; tip: string }> = [
  {
    id: "claude",
    company: "Anthropic",
    product: "Claude",
    tip: "In Claude's settings you can turn off “Help improve Claude” if you don't want chats used for training.",
  },
  {
    id: "codex",
    company: "OpenAI",
    product: "ChatGPT",
    tip: "In ChatGPT's settings you can turn off “Improve the model for everyone” if you don't want chats used for training.",
  },
];

/**
 * Step 2 — Connect your AI: Anthropic (Claude) and/or OpenAI (ChatGPT). At least one is needed
 * (ADR-0005 §0); each signs in through the CLI in the user's box (ADR-0016 §3).
 */
export default function AiPage({ searchParams }: PageProps<"/onboarding/ai">) {
  return (
    <Suspense fallback={<Loading />}>
      <Ai searchParams={searchParams} />
    </Suspense>
  );
}

async function Ai({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const progress = await requireStep("plan");
  const sp = await searchParams;
  const fakePlan = config().fakePlan;
  const ineligible =
    typeof sp["ineligible"] === "string" &&
    (sp["provider"] === "claude" || sp["provider"] === "codex")
      ? { provider: sp["provider"] as Provider, planType: sp["ineligible"] }
      : null;
  const connected = progress.plans;

  return (
    <Screen step={2}>
      <Title>Connect your AI</Title>
      <Lead>
        Rift does its work on your own Claude or ChatGPT account. Connect one or both. You sign in
        on their page; Rift never sees your password.
      </Lead>
      <div className="mt-6 space-y-3">
        {PROVIDERS.map((p) => (
          <ProviderCard
            key={p.id}
            provider={p}
            plan={connected.find((c) => c.provider === p.id) ?? null}
            ineligible={ineligible?.provider === p.id ? ineligible.planType : null}
            fakePlan={fakePlan}
          />
        ))}
      </div>
      <form action={finishPlan} className="mt-6 flex flex-1 flex-col">
        {connected.length > 0 && (
          <label className="flex min-h-14 cursor-pointer items-center justify-between gap-4 rounded-2xl border border-line p-4">
            <span>
              <span className="block text-base font-medium">Share with my household</span>
              <span className="mt-0.5 block text-[15px] text-muted">
                Family members you add can use it too. You&rsquo;ll see that they do, not what they
                ask. You can stop any time.
              </span>
            </span>
            <input
              type="checkbox"
              name="share"
              defaultChecked={connected.some((c) => c.shared)}
              className="peer sr-only"
            />
            <span
              aria-hidden
              className="relative h-7 w-12 shrink-0 rounded-full bg-mist transition-colors peer-checked:bg-brand-green peer-focus-visible:outline-3 peer-focus-visible:outline-brand/60 after:absolute after:top-1 after:left-1 after:size-5 after:rounded-full after:bg-white after:shadow after:transition-transform peer-checked:after:translate-x-5"
            />
          </label>
        )}
        <div className="mt-auto pt-8">
          <button className={buttonClass.primary} disabled={connected.length === 0}>
            Continue
          </button>
          {connected.length === 0 && (
            <p className="mt-2 text-center text-sm text-muted">Connect at least one to continue.</p>
          )}
        </div>
      </form>
      <Footer />
    </Screen>
  );
}

function ProviderCard({
  provider,
  plan,
  ineligible,
  fakePlan,
}: {
  provider: (typeof PROVIDERS)[number];
  plan: ConnectedPlan | null;
  ineligible: string | null;
  fakePlan: boolean;
}) {
  return (
    <section
      aria-labelledby={`card-${provider.id}`}
      className={`rounded-2xl border p-4 ${plan ? "border-brand-green/40 bg-brand-green/[0.04]" : "border-line bg-white"}`}
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 id={`card-${provider.id}`} className="text-[17px] font-medium">
            {provider.company} <span className="text-muted">({provider.product})</span>
          </h2>
          {plan ? (
            <p className="mt-0.5 flex items-center gap-1.5 text-[15px] font-medium text-[#126e49]">
              <span aria-hidden>✓</span> Connected · {planLabel(plan.provider, plan.planType)}
            </p>
          ) : (
            <p className="mt-0.5 text-[15px] text-muted">
              Works with a paid {provider.product} plan.
            </p>
          )}
        </div>
        <span
          aria-hidden
          className={`flex size-10 shrink-0 items-center justify-center rounded-xl text-base font-medium text-white ${provider.id === "claude" ? "bg-[#c96442]" : "bg-ink"}`}
        >
          {provider.product.charAt(0)}
        </span>
      </div>
      {ineligible && !plan && (
        <p role="alert" className="mt-3 rounded-xl bg-warn-bg p-3 text-[15px]">
          This account is on {planLabel(provider.id, ineligible).replace(/ plan$/, "")}, which
          doesn&rsquo;t include what Rift needs.{" "}
          <a
            className="font-medium text-brand underline underline-offset-4"
            href={
              provider.id === "claude"
                ? "https://claude.com/pricing"
                : "https://chatgpt.com/pricing"
            }
            target="_blank"
            rel="noopener noreferrer"
          >
            See plans
          </a>
        </p>
      )}
      {!plan && <PlanConnect provider={provider.id} fakePlan={fakePlan} />}
      {!plan && <Small className="mt-3 text-sm">{provider.tip}</Small>}
    </section>
  );
}
