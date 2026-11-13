import { Check, ChevronDown, Lock } from "lucide-react";
import type { Metadata } from "next";
import Image from "next/image";
import { planLabel, type Provider } from "@/lib/box";
import { config } from "@/lib/config";
import { requireStep } from "@/lib/dal";
import { type ConnectedPlan, maySharePlan } from "@/lib/onboarding";
import { stepNumber } from "@/lib/steps";
import { FilmHead, StartFrame } from "../../_components/onboarding";
import { actionsClass, buttonClass, LogoTile, Notice, StatusChip } from "../../_components/ui";
import { SignUpCard } from "../_components/start-card";
import { finishPlan } from "../actions";
import { DevConnect, PlanConnect } from "./plan-connect";
import { WarmBox } from "./warm-box";

export const metadata: Metadata = { title: "Bring your AI plan" };

/**
 * No page-wide `<Loading />`: it reads the session, so it blocks on the server and a tap keeps
 * the step on screen until this one is ready. A skeleton showed for React's ~300 ms minimum on
 * every step and then the page jumped in under it.
 */
export const instant = false;

/** Connect starts the family's box when it is stopped (up to 90 s) before Claude's sign-in. */
export const maxDuration = 300;

/**
 * Official marks from the providers' press kits (public/logos), shown at their own
 * proportions on a neutral tile, with the product named in words beside them.
 */
const PROVIDERS: Array<{
  id: Provider;
  company: string;
  product: string;
  logo: { src: string; width: number; height: number };
  pricing: string;
}> = [
  {
    id: "claude",
    company: "Anthropic",
    product: "Claude",
    logo: { src: "/logos/anthropic-symbol.svg", width: 22, height: 15 },
    pricing: "https://claude.com/pricing",
  },
  {
    id: "codex",
    company: "OpenAI",
    product: "ChatGPT",
    logo: { src: "/logos/openai-blossom.svg", width: 40, height: 40 },
    pricing: "https://chatgpt.com/pricing",
  },
];

/** "Pro" from "Claude Pro plan"; empty when the plan type is unknown. */
function tier(plan: ConnectedPlan): string {
  return planLabel(plan.provider, plan.planType)
    .replace(/^(Claude|ChatGPT)\s?/, "")
    .replace(/\s?plan$/, "");
}

/**
 * Flow A step 4 — Bring your AI plan: Anthropic (Claude) and/or OpenAI (ChatGPT). At least one is
 * needed (ADR-0005 §0); each signs in through the CLI in the family's box (ADR-0016 §3). No model
 * or reasoning choice. Only the admin and co-admin may share their plan with the family; children
 * skip this step and run on a parent's shared plan (ADR-0005, 2026-10-17). An adult or co-admin
 * whose family shares a plan may go on without one of their own (OT-057).
 */
export default function AiPage({ searchParams }: PageProps<"/start/ai">) {
  return <Ai searchParams={searchParams} />;
}

async function Ai({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const progress = await requireStep("ai");
  const sp = await searchParams;
  const fakePlan = config().fakePlan;
  const ineligible =
    typeof sp["ineligible"] === "string" &&
    (sp["provider"] === "claude" || sp["provider"] === "codex")
      ? { provider: sp["provider"] as Provider, planType: sp["ineligible"] }
      : null;
  const connected = progress.plans;
  // A plan the family shares is enough to go on (ADR-0005; OT-057). Their own goes first later.
  const familyPlan = connected.length === 0 ? (progress.familyPlans[0] ?? null) : null;
  const notConnected = PROVIDERS.filter((p) => !connected.some((c) => c.provider === p.id));

  return (
    <StartFrame
      step={stepNumber(progress.role, "ai")}
      exit
      pose="think"
      line={
        connected.length > 0
          ? "That's the plan I'll work on."
          : familyPlan
            ? "Your family shares a plan, so you're ready."
            : "I run on your own plan, so your chats stay yours."
      }
      card={<SignUpCard p={progress} />}
      dev={
        fakePlan && notConnected.length > 0
          ? notConnected.map((p) => <DevConnect key={p.id} provider={p.id} />)
          : undefined
      }
    >
      {!fakePlan && connected.length === 0 && !familyPlan && <WarmBox />}
      <FilmHead
        title="Bring your AI plan"
        sub="Otie works on your own plan: your chats, your scheduled jobs and its tools, such as images and search. Connect Claude or ChatGPT, or both."
      />

      {familyPlan && (
        <Notice className="mt-6">
          Your family shares a {planLabel(familyPlan.provider, familyPlan.planType)}, so Otie can
          work for you on it. You can continue now, or connect your own below. Your own goes first,
          and Otie only reads your mail on your own plan.
        </Notice>
      )}

      <div className="otie-in mt-8 grid gap-3">
        {PROVIDERS.map((p) => (
          <ProviderRow
            key={p.id}
            provider={p}
            plan={connected.find((c) => c.provider === p.id) ?? null}
            ineligible={ineligible?.provider === p.id ? ineligible.planType : null}
          />
        ))}
      </div>

      <p className="mt-4 flex items-center gap-2 text-[14px] text-muted">
        <Lock aria-hidden className="size-4 shrink-0" />
        You sign in on their page. Otie never sees your password.
      </p>

      <form action={finishPlan} className="mt-6 flex flex-1 flex-col">
        {connected.length > 0 && maySharePlan(progress.role) && (
          <ShareToggle defaultOn={connected.some((c) => c.shared)} />
        )}

        <details className="group mt-2">
          <summary className="-mx-2 inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-[15px] font-medium text-muted hover:text-ink">
            Good to know
            <ChevronDown
              aria-hidden
              className="size-4 transition-transform duration-200 group-open:rotate-180"
            />
          </summary>
          <div className="mt-1 space-y-2 rounded-xl bg-subtle p-4 text-[14px] leading-relaxed text-muted">
            <p>
              Otie picks the model and settings for each task. Its work counts towards your
              plan&rsquo;s usage, just like your own chats, and you get a heads-up before your plan
              runs out.
            </p>
            <p>
              Don&rsquo;t want your chats used for training? In Claude&rsquo;s settings, turn off
              &ldquo;Help improve Claude&rdquo;. In ChatGPT&rsquo;s settings, turn off
              &ldquo;Improve the model for everyone&rdquo;.
            </p>
            <p>
              Otie isn&rsquo;t made by or affiliated with Anthropic or OpenAI. Their names and logos
              belong to them.
            </p>
          </div>
        </details>

        <div className={actionsClass}>
          <button className={buttonClass.primary} disabled={connected.length === 0 && !familyPlan}>
            Continue
          </button>
          {connected.length === 0 && !familyPlan && (
            <p className="mt-2 text-center text-[13px] text-muted">
              Connect at least one to continue.
            </p>
          )}
        </div>
      </form>
    </StartFrame>
  );
}

function ProviderRow({
  provider,
  plan,
  ineligible,
}: {
  provider: (typeof PROVIDERS)[number];
  plan: ConnectedPlan | null;
  ineligible: string | null;
}) {
  const identity = (
    <>
      <LogoTile>
        <Image
          src={provider.logo.src}
          alt=""
          width={provider.logo.width}
          height={provider.logo.height}
        />
      </LogoTile>
      <div className="min-w-0 flex-auto">
        <h2 id={`card-${provider.id}`}>
          <span className="block text-[16px] leading-snug font-semibold">{provider.product}</span>{" "}
          <span className="block text-[14px] leading-snug text-muted">by {provider.company}</span>
        </h2>
      </div>
    </>
  );
  const label = plan ? tier(plan) : "";
  return (
    <section
      aria-labelledby={`card-${provider.id}`}
      className="rounded-option border border-line bg-white p-4"
    >
      {plan ? (
        <div className="flex items-center gap-3">
          {identity}
          <StatusChip>
            <Check aria-hidden className="size-3.5" strokeWidth={2.5} />
            Connected{label ? ` · ${label}` : ""}
          </StatusChip>
        </div>
      ) : (
        <PlanConnect provider={provider.id}>{identity}</PlanConnect>
      )}
      {ineligible && !plan && (
        <Notice role="alert" className="mt-4">
          This account is on {planLabel(provider.id, ineligible).replace(/ plan$/, "")}, which
          doesn&rsquo;t include what Otie needs.{" "}
          <a
            className="font-medium underline underline-offset-4"
            href={provider.pricing}
            target="_blank"
            rel="noopener noreferrer"
          >
            See plans
          </a>
        </Notice>
      )}
    </section>
  );
}

function ShareToggle({ defaultOn }: { defaultOn: boolean }) {
  return (
    <label className="mb-4 flex cursor-pointer items-start justify-between gap-4 rounded-option border border-line bg-white p-4">
      <span>
        <span className="block text-base font-medium">Share with my family</span>
        <span className="mt-0.5 block text-[14px] leading-relaxed text-muted">
          Your children and anyone in the family without their own plan can use it. You&rsquo;ll see
          that they do, not what they ask. You can stop any time.
        </span>
      </span>
      <input type="checkbox" name="share" defaultChecked={defaultOn} className="peer sr-only" />
      <span
        aria-hidden
        className="relative mt-0.5 h-7 w-12 shrink-0 rounded-full bg-line-strong transition-colors peer-checked:bg-brand peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-brand after:absolute after:top-1 after:left-1 after:size-5 after:rounded-full after:bg-white after:shadow-sm after:transition-transform peer-checked:after:translate-x-5"
      />
    </label>
  );
}
