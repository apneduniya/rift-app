import type { Metadata } from "next";
import { CalendarDays, House, MessageCircle, Users } from "lucide-react";
import { config } from "@/lib/config";
import { db } from "@/lib/db";
import { getFamily } from "@/lib/family";
import { clock } from "@/lib/automations";
import { getSettings } from "@/lib/settings";
import { requireStep } from "@/lib/dal";
import { describeSignIn, simPersonName, whatsAppLink } from "@/lib/onboarding";
import { stepNumber } from "@/lib/steps";
import { FilmHead, StartFrame } from "../../_components/onboarding";
import { actionsClass, buttonClass, ChatBubble, ChatPreview } from "../../_components/ui";
import { SignUpCard } from "../_components/start-card";
import { SummaryToggle } from "./summary-toggle";

export const metadata: Metadata = { title: "You're all set" };

/**
 * No page-wide `<Loading />`: it reads the session, so it blocks on the server and a tap keeps
 * the step on screen until this one is ready. A skeleton showed for React's ~300 ms minimum on
 * every step and then the page jumped in under it.
 */
export const instant = false;

/**
 * Flow A step 9 (and the end of B and C): sign-up is done (§7, "new design needed"): Otie
 * celebrates, the card shows everything set up, and the hand-off goes to WhatsApp and the first
 * live page, Family Week. The 6pm summary choice (on by default) is saved here.
 */
export default function DonePage() {
  return <Done />;
}

/** Things to ask, about this family: a child's name only if they have one in the family. */
function tryAsking(child: string | null): string[] {
  return [
    "What does this week look like?",
    child
      ? `What's coming up for ${child} at school?`
      : "Remind me tomorrow at 8am to call the school",
  ];
}

async function Done() {
  const p = await requireStep("done");
  const c = config();
  const first = p.displayName?.split(" ")[0] ?? null;
  const family = await getFamily(db(), p.userId);
  const child =
    family?.members.find((m) => m.role === "child" || m.role === "child_profile")?.name ?? null;
  const open = whatsAppLink({
    riftNumber: c.whatsappNumber,
    simUrl: c.waSimUrl,
    simName: simPersonName(p.displayName, p.userId),
  });
  return (
    <StartFrame
      step={p.status === "onboarding" ? stepNumber(p.role, "done") : undefined}
      exit={p.status === "onboarding"}
      pose="celebrate"
      line={first ? `That's everything, ${first}. See you in WhatsApp.` : "That's everything."}
      card={<SignUpCard p={p} />}
    >
      <FilmHead
        title={`You're all set${first ? `, ${first}` : ""}`}
        sub={
          p.role === "child"
            ? "Carry on in WhatsApp. Family Week shows your family's week, from your parents' calendars."
            : "Carry on in WhatsApp. Family Week is ready to open: it shows the family's week from the calendars you connected."
        }
      />
      <ChatPreview label="Things to ask Otie" subtitle="Things to ask" className="otie-in mt-8">
        {tryAsking(child).map((t) => (
          <ChatBubble key={t} from="me">
            {t}
          </ChatBubble>
        ))}
      </ChatPreview>
      {p.member && (
        <SummaryToggle
          defaultOn={p.member.dailySummary}
          at={clock((await getSettings(db(), p.userId))?.summaryAt ?? "18:00")}
        />
      )}
      <div className="mt-6 grid gap-3 tab:grid-cols-3">
        <a href="/p/week" className={`${buttonClass.secondary} min-h-11 text-[14px]`}>
          <CalendarDays aria-hidden className="size-4" />
          Family Week
        </a>
        <a href="/home" className={`${buttonClass.secondary} min-h-11 text-[14px]`}>
          <House aria-hidden className="size-4" />
          Your Otie home
        </a>
        <a href="/family" className={`${buttonClass.secondary} min-h-11 text-[14px]`}>
          <Users aria-hidden className="size-4" />
          Family and access
        </a>
      </div>
      <p className="mt-5 text-[14px] leading-relaxed text-muted">
        {describeSignIn(p.signInMethods)}{" "}
        <a className="otie-hit font-medium text-ink underline underline-offset-4" href="/account">
          Your account
        </a>
      </p>
      <div className={actionsClass}>
        <a href={open} target="_blank" rel="noopener noreferrer" className={buttonClass.primary}>
          <MessageCircle aria-hidden className="size-5" />
          Open WhatsApp
        </a>
      </div>
    </StartFrame>
  );
}
