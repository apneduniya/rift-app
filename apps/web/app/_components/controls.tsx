import type { ChangeEventHandler, ReactNode } from "react";
import { memberColourClass } from "./ui";

/**
 * Form controls of the approved UI (prototype `.tg`, `.seg`, `.swatches`, `.opt`), built on native
 * inputs so forms post without script, keyboards work as usual (arrow keys move inside a radio
 * group) and each control keeps a plain accessible name. Styling is classes only (no `style`
 * attributes, integration doc §2.3). No hooks here: a client parent passes `onChange` when a
 * control saves at once.
 */

/** An on/off switch (prototype `.tg`): a checkbox with `role="switch"`, named by `label`. */
export function Switch({
  label,
  name,
  checked,
  defaultChecked,
  disabled,
  onChange,
  form,
  id,
}: {
  label: string;
  name?: string;
  checked?: boolean;
  defaultChecked?: boolean;
  disabled?: boolean;
  onChange?: ChangeEventHandler<HTMLInputElement>;
  form?: string;
  id?: string;
}) {
  return (
    <label className="relative inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center has-disabled:cursor-not-allowed has-disabled:opacity-50">
      <input
        type="checkbox"
        role="switch"
        id={id}
        name={name}
        form={form}
        checked={checked}
        defaultChecked={defaultChecked}
        disabled={disabled}
        onChange={onChange}
        className="peer absolute inset-0 z-10 m-0 cursor-pointer appearance-none rounded-full opacity-0 disabled:cursor-not-allowed"
      />
      <span
        aria-hidden
        className="relative block h-7 w-[46px] rounded-[14px] bg-[#cfccc6] transition-colors duration-200 peer-checked:bg-focus peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-focus after:absolute after:top-[3px] after:left-[3px] after:size-[22px] after:rounded-full after:bg-white after:shadow-[0_1px_3px_rgb(0_0_0/0.22)] after:transition-transform after:duration-300 after:ease-(--ease-pop) peer-checked:after:translate-x-[18px]"
      />
      <span className="sr-only">{label}</span>
    </label>
  );
}

/** A segmented choice (prototype `.seg`): radios that look like a pill of buttons. */
export function Segmented({
  label,
  name,
  options,
  value,
  defaultValue,
  onChange,
  disabled,
}: {
  label: string;
  name: string;
  options: ReadonlyArray<{ value: string; label: string; disabled?: boolean }>;
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="inline-flex max-w-full gap-0.5 rounded-[12px] bg-mist p-[3px]"
    >
      {options.map((o) => (
        <label key={o.value} className="relative min-w-0">
          <input
            type="radio"
            name={name}
            value={o.value}
            checked={value === undefined ? undefined : value === o.value}
            defaultChecked={defaultValue === undefined ? undefined : defaultValue === o.value}
            disabled={disabled || o.disabled}
            onChange={onChange ? () => onChange(o.value) : undefined}
            className="peer absolute inset-0 m-0 cursor-pointer opacity-0 disabled:cursor-not-allowed"
          />
          <span className="flex min-h-11 items-center justify-center rounded-[9px] px-[13px] py-1 text-center text-[14px] leading-tight font-semibold text-ink-2 transition-colors peer-checked:bg-white peer-checked:text-ink peer-checked:shadow-[0_1px_2px_rgb(0_0_0/0.08)] peer-focus-visible:outline-2 peer-focus-visible:outline-offset-1 peer-focus-visible:outline-focus peer-disabled:opacity-45">
            {o.label}
          </span>
        </label>
      ))}
    </div>
  );
}

/**
 * Colour swatches (prototype `.swatches`): one radio per member colour. A colour someone else has
 * is disabled and crossed out, and its name says whose it is; the colour is never the only cue.
 */
export function Swatches({
  name = "colour",
  colours,
  value,
  defaultValue,
  onChange,
  form,
}: {
  name?: string;
  colours: ReadonlyArray<{ id: string; label: string; takenBy?: string | null }>;
  value?: string | null;
  defaultValue?: string | null;
  onChange?: (value: string) => void;
  form?: string;
}) {
  return (
    <div role="radiogroup" aria-label="Colour" className="flex flex-wrap gap-3.5 p-1.5">
      {colours.map((c) => {
        const taken = Boolean(c.takenBy);
        return (
          <label
            key={c.id}
            title={taken ? `${c.takenBy}’s colour` : c.label}
            className={`relative block ${taken ? "cursor-not-allowed" : "cursor-pointer"}`}
          >
            <input
              type="radio"
              name={name}
              value={c.id}
              form={form}
              disabled={taken}
              checked={value === undefined ? undefined : value === c.id}
              defaultChecked={defaultValue === undefined ? undefined : defaultValue === c.id}
              onChange={onChange ? () => onChange(c.id) : undefined}
              className="peer absolute inset-0 z-10 m-0 cursor-pointer appearance-none rounded-full opacity-0 disabled:cursor-not-allowed"
            />
            <span
              aria-hidden
              className={`relative block size-11 rounded-full transition-transform duration-150 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-[7px] peer-focus-visible:outline-focus before:absolute before:-inset-1.5 before:rounded-full before:border-[2.5px] before:border-ink before:opacity-0 before:transition-opacity peer-checked:before:opacity-100 ${memberColourClass[c.id]?.bg ?? "bg-member-none"} ${taken ? "opacity-30 after:absolute after:inset-x-2 after:top-1/2 after:h-0.5 after:-rotate-45 after:bg-white" : "hover:scale-[1.06]"}`}
            />
            <span className="sr-only">
              {c.label}
              {taken ? `, ${c.takenBy}’s colour` : ""}
            </span>
          </label>
        );
      })}
    </div>
  );
}

/** An option card (prototype `.opt`): a big radio with a title, a line and an optional tag. */
export function OptionCard({
  name,
  value,
  title,
  line,
  tag,
  checked,
  defaultChecked,
  onChange,
  form,
}: {
  name: string;
  value: string;
  title: string;
  line: string;
  tag?: string | null;
  checked?: boolean;
  defaultChecked?: boolean;
  onChange?: () => void;
  form?: string;
}) {
  return (
    <label className="relative block min-h-[82px] cursor-pointer rounded-[14px] border border-line bg-white px-5 py-4 transition-colors hover:border-[#cfccc6] has-checked:bg-sky-sel">
      <input
        type="radio"
        name={name}
        value={value}
        form={form}
        checked={checked}
        defaultChecked={defaultChecked}
        onChange={onChange}
        className="peer absolute inset-0 z-10 m-0 cursor-pointer appearance-none rounded-full opacity-0 disabled:cursor-not-allowed"
      />
      <span className="block pr-28 text-[19px] font-semibold transition-colors peer-checked:text-sky-ink max-sm:pr-0">
        {title}
      </span>
      <span className="mt-[3px] block text-[15px] text-muted">{line}</span>
      {tag ? (
        <span className="absolute top-4 right-4 rounded-full bg-sky-bg px-2.5 py-1 text-[12px] font-semibold text-sky-ink max-sm:static max-sm:mt-2 max-sm:inline-block">
          {tag}
        </span>
      ) : null}
      <span
        aria-hidden
        className="pointer-events-none absolute -inset-px rounded-[14px] border-2 border-sky opacity-0 transition-opacity peer-checked:opacity-100 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-focus"
      />
    </label>
  );
}

/** A settings row (prototype `.set-row`): a bold label and a quiet line, the control on the right. */
export function SetRow({
  title,
  sub,
  children,
}: {
  title: ReactNode;
  sub?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-4 border-t border-line/70 py-3.5 first:border-t-0 first:pt-1">
      <span className="min-w-0 flex-1 basis-60">
        <b className="block font-semibold">{title}</b>
        {sub ? <span className="block text-[13px] text-muted">{sub}</span> : null}
      </span>
      {children}
    </div>
  );
}
