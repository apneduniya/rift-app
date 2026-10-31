"use client";

import { useRouter } from "next/navigation";
import { createContext, type ReactNode, use, useState, useTransition } from "react";
import type { PortalActionResult } from "@/lib/portal-actions";
import type { WeekCard, WeekPerson } from "@/lib/week";
import { buttonClass, MemberAvatar } from "../../../_components/ui";
import { answerAsk, handOver } from "../actions";

/**
 * The handover in the item drawer (prototype `weekDrawer`), the same as in chat: "Ask someone to
 * take it" (the other person is asked in their own chat; a child profile is given it at once),
 * "Take it from Maya" / "I'll take it" (the owner is asked), and, when the ask waits for the
 * viewer, their own answer. The choice sits in the drawer's body, the buttons in its footer, so
 * both read one small state here. Disabled while a request is on its way: one tap is one ask (the
 * server ignores a repeat anyway).
 */
interface State {
  to: string;
  setTo: (id: string) => void;
  pending: boolean;
  message: string | null;
  run: (fn: () => Promise<PortalActionResult>) => void;
}

const Ctx = createContext<State | null>(null);
const useHandover = () => {
  const s = use(Ctx);
  if (!s) throw new Error("outside HandoverProvider");
  return s;
};

export function HandoverProvider({ first, children }: { first: string; children: ReactNode }) {
  const [to, setTo] = useState(first);
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const run = (fn: () => Promise<PortalActionResult>) =>
    start(async () => {
      const r = await fn();
      setMessage(r.message);
    });
  return <Ctx value={{ to, setTo, pending, message, run }}>{children}</Ctx>;
}

/** "Ask someone to take it": one radio per person who could take it. */
export function OwnerPick({ people, owned }: { people: WeekPerson[]; owned: boolean }) {
  const { to, setTo, pending } = useHandover();
  return (
    <fieldset disabled={pending}>
      <legend className="mb-2.5 text-[14px] font-semibold text-ink-2">
        {owned ? "Ask someone to take it" : "Give it to someone else"}
      </legend>
      <div className="grid gap-2">
        {people.map((p) => (
          <label
            key={p.id}
            className="flex min-h-12 cursor-pointer items-center gap-3 rounded-control border border-line bg-white px-3 py-2.5 has-checked:border-sky-ink has-checked:bg-sky-sel"
          >
            <input
              type="radio"
              name="to"
              value={p.id}
              checked={to === p.id}
              onChange={() => setTo(p.id)}
              className="size-[18px] accent-sky-ink"
            />
            <MemberAvatar name={p.name} colour={p.colour} size="sm" />
            <span className="font-medium">{p.name}</span>
            {p.role === "child_profile" ? (
              <span className="ml-auto text-[13px] text-muted">Profile you manage</span>
            ) : null}
          </label>
        ))}
      </div>
      <p className="mt-2.5 text-[13px] text-muted">
        {people.find((p) => p.id === to)?.role === "child_profile"
          ? "A child profile has no chat: it's theirs straight away."
          : "The ask goes to their own chat. If they say yes, it changes to their colour."}
      </p>
    </fieldset>
  );
}

/** What happened, read out (prototype toast), in the drawer's body. */
export function HandoverStatus() {
  const { pending, message } = useHandover();
  return (
    <p role="status" aria-live="polite" className="min-h-5 text-[14px] text-ink-2">
      {pending ? "Asking…" : message}
    </p>
  );
}

/** The footer's buttons for one item. */
export function HandoverButtons({
  card,
  people,
  canAsk,
}: {
  card: WeekCard;
  people: WeekPerson[];
  /** The owner pick is shown (the viewer may give it). */
  canAsk: boolean;
}) {
  const { to, pending, run } = useHandover();
  const me = people.find((p) => p.me);
  const target = people.find((p) => p.id === to);
  const ask = (member: string) => run(() => handOver(card.id, member));
  return (
    <>
      {canAsk && target ? (
        <button
          type="button"
          className={`${buttonClass.primary} w-auto!`}
          disabled={pending}
          onClick={() => ask(target.id)}
        >
          {target.role === "child_profile" ? `Give it to ${target.name}` : "Send the ask"}
        </button>
      ) : null}
      {card.canTake && me ? (
        <button
          type="button"
          className={`${canAsk ? buttonClass.secondary : buttonClass.primary} w-auto!`}
          disabled={pending}
          onClick={() => ask(me.id)}
        >
          {card.owner.role === "child_profile" ? "I'll take it" : `Take it from ${card.owner.name}`}
        </button>
      ) : null}
    </>
  );
}

/** The viewer's own answer to an open ask ("Take it" / "Not this time"; a take: "Give it"). */
export function AnswerButtons({
  handoverId,
  take,
  small = false,
}: {
  handoverId: string;
  /** The viewer is the owner and someone asked to take it. */
  take: boolean;
  small?: boolean;
}) {
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const [answered, setAnswered] = useState(false);
  const router = useRouter();
  const answer = (a: "yes" | "no") =>
    start(async () => {
      const r = await answerAsk(handoverId, a);
      setMessage(r.message);
      setAnswered(r.ok);
      // Show the answer first; then the page catches up (the ask leaves Home, the owner changes).
      setTimeout(() => router.refresh(), r.ok ? 2500 : 0);
    });
  if (answered)
    return (
      <p role="status" aria-live="polite" className="text-[14px] font-medium text-ok">
        {message}
      </p>
    );
  return (
    <div>
      <div className="flex flex-wrap gap-2.5">
        <button
          type="button"
          className={small ? buttonClass.smallDark : `${buttonClass.primary} w-auto!`}
          disabled={pending}
          onClick={() => answer("yes")}
        >
          {take ? "Give it" : "Take it"}
        </button>
        <button
          type="button"
          className={small ? buttonClass.small : `${buttonClass.secondary} w-auto!`}
          disabled={pending}
          onClick={() => answer("no")}
        >
          {take ? "Keep it" : "Not this time"}
        </button>
      </div>
      <p role="status" aria-live="polite" className="mt-2 min-h-5 text-[14px] text-ink-2">
        {pending ? "Sending your answer…" : message}
      </p>
    </div>
  );
}
