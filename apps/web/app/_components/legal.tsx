import type { ReactNode } from "react";
import { Notice, Screen } from "./ui";

/** S16: plain-language summary first, then the full text, with a date and version. */
export function LegalPage({
  title,
  version,
  summary,
  children,
}: {
  title: string;
  version: string;
  summary: string[];
  children: ReactNode;
}) {
  return (
    <Screen prose>
      <article>
        <h1 className="text-[28px] leading-[1.15] font-semibold tracking-[-0.03em] md:text-[32px]">
          {title}
        </h1>
        <p className="mt-2 text-[14px] text-muted">{version}</p>
        <Notice className="mt-6">
          Draft for the closed beta. This placeholder will be replaced by the reviewed text before
          launch.
        </Notice>
        <section
          className="mt-8 rounded-2xl border border-line bg-surface p-5"
          aria-labelledby="summary"
        >
          <h2 id="summary" className="text-[15px] font-semibold">
            In short
          </h2>
          <ul className="mt-3 space-y-2.5 text-[15px] leading-relaxed">
            {summary.map((s) => (
              <li key={s} className="flex gap-3">
                <span aria-hidden className="mt-[9px] size-1.5 shrink-0 rounded-full bg-brand" />
                {s}
              </li>
            ))}
          </ul>
        </section>
        <div className="mt-10 space-y-4 text-base leading-[1.7] text-ink/90 [&_h2]:mt-10 [&_h2]:text-lg [&_h2]:font-semibold [&_h2]:tracking-[-0.01em] [&_h2]:text-ink">
          {children}
        </div>
      </article>
    </Screen>
  );
}
