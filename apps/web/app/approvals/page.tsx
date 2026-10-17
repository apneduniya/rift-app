import { ShieldCheck } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";
import { type ApprovalView, listApprovals, userTimeZone } from "@/lib/activity";
import { requireMember } from "@/lib/dal";
import { db } from "@/lib/db";
import { portalActionsEnabled } from "@/lib/portal-actions";
import { formatWhen } from "@/lib/when";
import { AppNav } from "../_components/app-nav";
import { Group, Lead, Loading, Notice, Screen, StatusChip, Title } from "../_components/ui";
import { SignOut } from "../start/_components/signout";
import { AnswerButtons } from "./answer-buttons";

export const metadata: Metadata = { title: "Approvals" };

/**
 * Approvals (MVP scope Part 6 C, Flow E3 step 2): every action waiting for the person's yes,
 * showing exactly what will happen (the same text as the card in their chat), with Yes and No,
 * and the history below. Answering here and in chat is the same request: the first answer wins,
 * the action runs at most once (ADR-0010 §4, as built 2026-10-18).
 */
export default function ApprovalsPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Approvals />
    </Suspense>
  );
}

const STATE: Record<ApprovalView["state"], { label: string; tone: "ok" | "muted" | "warn" }> = {
  executed: { label: "Done", tone: "ok" },
  approved: { label: "In progress", tone: "muted" },
  declined: { label: "You said no", tone: "muted" },
  expired: { label: "Expired", tone: "muted" },
  failed: { label: "Didn't work", tone: "warn" },
  pending: { label: "Waiting", tone: "warn" },
};

const VIA: Record<string, string> = {
  chat: "in your chat",
  card: "in your chat",
  portal: "here",
};

const yesLabel = (capability: string) =>
  capability === "email.send" ? "Yes, send" : capability === "booking.create" ? "Yes, book" : "Yes";

async function Approvals() {
  const p = await requireMember();
  const now = new Date();
  const [{ pending, history }, timeZone] = await Promise.all([
    listApprovals(db(), p.userId, now),
    userTimeZone(db(), p.userId),
  ]);
  const canAnswer = portalActionsEnabled();
  return (
    <Screen header={<SignOut />}>
      <AppNav current="approvals" pending={pending.length} />
      <Title>Waiting for your yes</Title>
      <Lead>
        Otie asks before it sends mail outside the family, invites people, books or pays. The same
        request is in your WhatsApp chat: answer in either place.
      </Lead>
      {!canAnswer && pending.length > 0 && (
        <Notice tone="info" className="mt-6">
          Answer these in your WhatsApp chat with Otie for now.
        </Notice>
      )}

      {pending.length === 0 ? (
        <Notice tone="info" className="mt-8">
          Nothing is waiting for you.
        </Notice>
      ) : (
        <ul className="mt-8 space-y-4" aria-label="Waiting for your yes">
          {pending.map((a) => (
            <li
              key={a.id}
              className="rounded-2xl border border-line bg-white p-4 shadow-[0_1px_2px_rgb(0_0_0/0.03)]"
            >
              <p className="text-[15px] leading-relaxed whitespace-pre-line text-ink">{a.card}</p>
              <p className="mt-3 text-[13px] text-muted">
                Asked {formatWhen(a.createdAt, timeZone, now)} · open until{" "}
                {formatWhen(a.expiresAt, timeZone, now)}
              </p>
              {canAnswer && <AnswerButtons id={a.id} yesLabel={yesLabel(a.capability)} />}
            </li>
          ))}
        </ul>
      )}

      <h2 className="mt-10 text-[17px] font-semibold">History</h2>
      {history.length === 0 ? (
        <p className="mt-2 text-[15px] text-muted">Answered requests show here.</p>
      ) : (
        <Group as="ul" className="mt-3">
          {history.map((a) => {
            const s = STATE[a.state];
            const first = a.card.split("\n")[0]?.replace(/\?$/, "") ?? "";
            return (
              <li key={a.id} className="flex items-start gap-3 p-4">
                <div className="min-w-0 flex-1">
                  <p className="text-[15px] leading-snug font-medium">{first}</p>
                  <p className="mt-0.5 text-[13px] text-muted">
                    {a.decidedAt
                      ? `${a.state === "declined" ? "Declined" : "Approved"} by you ${VIA[a.decidedVia ?? "chat"] ?? ""} · ${formatWhen(a.decidedAt, timeZone, now)}`
                      : `Asked ${formatWhen(a.createdAt, timeZone, now)}`}
                  </p>
                </div>
                <StatusChip tone={s.tone}>{s.label}</StatusChip>
              </li>
            );
          })}
        </Group>
      )}

      <p className="mt-8 flex items-start gap-2 text-[14px] leading-relaxed text-muted">
        <ShieldCheck aria-hidden className="mt-0.5 size-4 shrink-0" />
        Otie does exactly what the request shows, once. If anything changes before you answer, it
        asks again.
      </p>
    </Screen>
  );
}
