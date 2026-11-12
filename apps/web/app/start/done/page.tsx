import type { Metadata } from "next";
import { CalendarDays, ChevronRight, House, MessageCircle, UserRound, Users } from "lucide-react";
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
  // The row hints match what this person can do there (only parents add family or change roles).
  const isChild = p.role === "child";
  const manages = family?.myRole === "admin" || family?.myRole === "co_admin";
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
      <nav aria-label="Where to next" className="mt-6">
        <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-white">
          {[
            {
              href: "/p/week",
              icon: CalendarDays,
              label: "Family Week",
              hint: isChild
                ? "The family's week, from your parents' calendars"
                : "The family's week, from your calendars",
            },
            { href: "/home", icon: House, label: "Your Otie home", hint: "Today, asks and pages" },
            {
              href: "/family",
              icon: Users,
              label: "Family and access",
              hint: manages
                ? "Add family, change who can do what"
                : "Who's in the family and what they can do",
            },
            {
              href: "/account",
              icon: UserRound,
              label: "Your account",
              hint: describeSignIn(p.signInMethods) ?? "How you sign in",
            },
          ].map(({ href, icon: Icon, label, hint }) => (
            <li key={href}>
              <a
                href={href}
                className="flex min-h-14 items-center gap-3.5 px-4 py-3 hover:bg-subtle focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus"
              >
                <Icon aria-hidden className="size-5 shrink-0 text-ink-2" />
                <span className="min-w-0 flex-1">
                  <span className="block text-base font-medium">{label}</span>
                  <span className="block text-[14px] leading-snug text-muted">{hint}</span>
                </span>
                <ChevronRight aria-hidden className="size-4 shrink-0 text-muted" />
              </a>
            </li>
          ))}
        </ul>
      </nav>
      <div className={actionsClass}>
        <a href={open} target="_blank" rel="noopener noreferrer" className={buttonClass.primary}>
          <MessageCircle aria-hidden className="size-5" />
          Open WhatsApp
        </a>
      </div>
    </StartFrame>
  );
}
