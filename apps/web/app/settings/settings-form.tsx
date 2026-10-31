"use client";

import type { ChatStyle, MemberColour } from "@rift/db";
import {
  type ChangeEvent,
  type ReactNode,
  useActionState,
  useEffect,
  useRef,
  useState,
} from "react";
import { COLOUR_NAME, STYLE_COPY } from "@/lib/style";
import { OptionCard, SetRow, Swatches, Switch } from "../_components/controls";
import { buttonClass, Card, inputClass } from "../_components/ui";
import { type SettingsState, updateSettings } from "./actions";

export interface SettingsDefaults {
  style: ChatStyle | null;
  colour: MemberColour | null;
  dailySummary: boolean;
  summaryAt: string;
  summaryLevel: "full" | "less";
  quietStart: string | null;
  quietEnd: string | null;
  emailBackup: boolean;
}

const FORM = "settings-form";
const timeClass = `${inputClass} w-auto! min-w-[130px]`;

/**
 * Every personal choice (prototype Settings): how Otie talks, your colour, the daily summary,
 * quiet hours and the email backup. Each change saves on its own, like the prototype: the
 * controls belong to one form (`form=`), which is sent a moment after the last change, through
 * the same validated Server Action as before. Without script, a Save button does it.
 *
 * `plan` and `account` are the server-rendered AI plan and leave cards, placed in the grid.
 */
export function SettingsForm({
  styles,
  recommended,
  colours,
  defaults,
  timeZone,
  plan,
  account,
}: {
  styles: readonly ChatStyle[];
  recommended: ChatStyle;
  colours: Array<{ id: MemberColour; taken: boolean }>;
  defaults: SettingsDefaults;
  timeZone: string;
  plan: ReactNode;
  account: ReactNode;
}) {
  const [state, action, pending] = useActionState<SettingsState, FormData>(updateSettings, {
    ok: false,
    error: null,
  });
  const form = useRef<HTMLFormElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [quiet, setQuiet] = useState(defaults.quietStart !== null);
  const [toast, setToast] = useState(false);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  useEffect(() => {
    if (!state.ok && !state.error) return;
    setToast(true);
    if (state.error) return;
    const t = setTimeout(() => setToast(false), 2500);
    return () => clearTimeout(t);
  }, [state]);
  const save = (e: ChangeEvent<HTMLDivElement>) => {
    // Only this form's controls; the plan card has forms of its own.
    if ((e.target as HTMLInputElement).form?.id !== FORM) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => form.current?.requestSubmit(), 450);
  };

  return (
    <>
      <div className="otie-cols otie-in" onChange={save}>
        <div className="otie-stack">
          <Card id="talk" title="How Otie talks to you">
            <div role="radiogroup" aria-label="How Otie talks to you" className="space-y-3">
              {styles.map((id) => (
                <OptionCard
                  key={id}
                  name="style"
                  value={id}
                  form={FORM}
                  title={STYLE_COPY[id].name}
                  line={STYLE_COPY[id].line}
                  tag={id === recommended ? "Recommended" : null}
                  defaultChecked={(defaults.style ?? recommended) === id}
                />
              ))}
            </div>
            <p className="mt-3 text-[13px] text-muted">Only your own chat changes.</p>
          </Card>
          <Card id="colour" title="Your colour">
            <Swatches
              form={FORM}
              defaultValue={defaults.colour}
              colours={colours.map((c) => ({
                id: c.id,
                label: COLOUR_NAME[c.id],
                takenBy: c.taken ? "someone else" : null,
              }))}
            />
            <p className="mt-2 text-[13px] text-muted">
              Everything you own shows in this colour on Family Week, and on your calendar events
              that have no guests. A crossed-out colour belongs to someone else.
            </p>
          </Card>
        </div>

        <div className="otie-stack">
          <Card id="messages" title="Messages">
            <SetRow
              title="Daily summary"
              sub="One message a day in your chat with what’s coming up."
            >
              <span className="flex items-center gap-3">
                <label htmlFor="summaryAt" className="sr-only">
                  Summary time
                </label>
                <input
                  id="summaryAt"
                  name="summaryAt"
                  form={FORM}
                  type="time"
                  required
                  defaultValue={defaults.summaryAt}
                  className={timeClass}
                  aria-describedby="tz"
                />
                <Switch
                  label="Daily summary"
                  name="dailySummary"
                  form={FORM}
                  defaultChecked={defaults.dailySummary}
                />
              </span>
            </SetRow>
            <SetRow title="How much" sub="Nothing is sent on a day with nothing worth saying.">
              <label htmlFor="summaryLevel" className="sr-only">
                How much
              </label>
              <select
                id="summaryLevel"
                name="summaryLevel"
                form={FORM}
                defaultValue={defaults.summaryLevel}
                className={`${inputClass} w-auto!`}
              >
                <option value="full">What&rsquo;s worth knowing</option>
                <option value="less">Less: only what needs me</option>
              </select>
            </SetRow>
            <SetRow title="Quiet hours" sub="No summaries or scheduled updates in these hours.">
              <Switch
                label="Quiet hours"
                form={FORM}
                checked={quiet}
                onChange={(e) => setQuiet(e.target.checked)}
              />
              {quiet ? (
                <span className="flex basis-full items-center gap-2">
                  <input
                    name="quietStart"
                    form={FORM}
                    type="time"
                    aria-label="Quiet from"
                    defaultValue={defaults.quietStart ?? "22:00"}
                    className={timeClass}
                  />
                  <span className="text-muted">to</span>
                  <input
                    name="quietEnd"
                    form={FORM}
                    type="time"
                    aria-label="Quiet until"
                    defaultValue={defaults.quietEnd ?? "07:00"}
                    className={timeClass}
                  />
                </span>
              ) : null}
            </SetRow>
            <SetRow
              title="Backup email"
              sub="If WhatsApp is down, email me the same message. Your choice is saved now; backup emails start soon."
            >
              <Switch
                label="Backup email"
                name="emailBackup"
                form={FORM}
                defaultChecked={defaults.emailBackup}
              />
            </SetRow>
            <p id="tz" className="mt-1 text-[13px] text-muted">
              Times are in your time zone ({timeZone}).
            </p>
          </Card>
          {plan}
          {account}
        </div>
      </div>

      <form id={FORM} ref={form} action={action}>
        <noscript>
          <button className={`${buttonClass.smallDark} mt-6`}>Save</button>
        </noscript>
      </form>
      <p
        role="status"
        aria-live="polite"
        className={`pointer-events-none fixed inset-x-0 bottom-24 z-30 mx-auto w-max max-w-[90vw] rounded-full px-4 py-2 text-[14px] font-semibold shadow-float transition-opacity duration-200 md:bottom-6 ${
          !toast || pending
            ? "opacity-0"
            : state.error
              ? "bg-danger text-white opacity-100"
              : "bg-ink text-white opacity-100"
        }`}
      >
        {toast && !pending ? (state.error ?? "Saved.") : ""}
      </p>
    </>
  );
}
