import { db } from "@/lib/db";
import { getFamily } from "@/lib/family";
import type { Progress } from "@/lib/onboarding";
import { loadOwnWhatsApp } from "@/lib/own-whatsapp";
import { currentStep, stepsFor, type Step } from "@/lib/steps";
import { COLOUR_NAME, STYLE_COPY } from "@/lib/style";
import { type CardRow, StartCard } from "../../_components/onboarding";
import { MemberAvatar, memberColourClass } from "../../_components/ui";

/**
 * The profile card on each sign-up screen (row O8): what this person has set up so far, read from
 * the same data as the steps themselves (`getProgress`; linked WhatsApp groups for parents; the
 * family). A row shows once its step is behind them, so nothing here is a promise.
 */
export async function SignUpCard({ p }: { p: Progress }) {
  const at = currentStep(p);
  const order = stepsFor(p.role);
  const past = (s: Step) => at === "done" || order.indexOf(at) > order.indexOf(s);
  const parent = p.role === "admin" || p.role === "co_admin";
  const [own, family] = await Promise.all([
    parent ? loadOwnWhatsApp(db(), p.userId).catch(() => null) : null,
    getFamily(db(), p.userId).catch(() => null),
  ]);

  const rows: CardRow[] = [];
  if (p.whatsappLinked) rows.push({ label: "WhatsApp", sub: "your chat with Otie", done: true });
  const ok = (toolkit: string) => p.apps[toolkit] === "ok";
  if (ok("gmail") || ok("googlecalendar"))
    rows.push({
      label: ok("gmail") ? "Gmail" : "Google Calendar",
      sub: ok("gmail") && ok("googlecalendar") ? "Calendar" : null,
      done: true,
    });
  if (ok("outlook"))
    rows.push({ label: "Outlook", sub: ok("microsoft_teams") ? "Teams" : null, done: true });
  const groups = (own?.phones ?? [])
    .filter((ph) => ph.status === "linked")
    .reduce((n, ph) => n + ph.chats.filter((c) => c.picked).length, 0);
  if (groups > 0)
    rows.push({
      label: "WhatsApp groups",
      sub: groups === 1 ? "1 group" : `${groups} groups`,
      done: true,
    });
  for (const plan of p.plans)
    rows.push({
      label: plan.provider === "claude" ? "Claude" : "ChatGPT",
      sub: "AI plan",
      done: true,
    });
  if (past("personality") && p.member?.style)
    rows.push({ label: "Talks", value: STYLE_COPY[p.member.style].name });
  if (past("personality") && p.member?.colour)
    rows.push({
      label: "Colour",
      value: (
        <>
          <span
            aria-hidden
            className={`size-4 rounded-full ${memberColourClass[p.member.colour]?.bg ?? ""}`}
          />
          {COLOUR_NAME[p.member.colour]}
        </>
      ),
    });
  const others = (family?.members ?? []).filter((m) => !m.isMe);
  if (others.length > 0)
    rows.push({
      label: "Family",
      value: (
        <span className="flex -space-x-1.5">
          {others.slice(0, 5).map((m) => (
            <MemberAvatar key={m.id} name={m.name} colour={m.colour} size="sm" />
          ))}
          <span className="sr-only">{others.map((m) => m.name).join(", ")}</span>
        </span>
      ),
    });

  return (
    <StartCard
      person={{
        name: p.displayName ?? "You",
        email: p.email,
        colour: past("personality") ? (p.member?.colour ?? null) : null,
      }}
      rows={rows}
    />
  );
}
