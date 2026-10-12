import type { ReactNode } from "react";
import { Footer, Screen } from "./ui";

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
    <Screen>
      <article>
        <h1 className="text-[28px] leading-[1.15] font-medium tracking-[-0.025em]">{title}</h1>
        <p className="mt-2 text-[15px] text-muted">{version}</p>
        <p className="mt-4 rounded-2xl bg-warn-bg p-4 text-[15px]">
          Draft for the closed beta. This placeholder will be replaced by the reviewed text before
          launch.
        </p>
        <section className="mt-6 rounded-2xl bg-surface p-4" aria-labelledby="summary">
          <h2 id="summary" className="text-lg font-medium">
            In short
          </h2>
          <ul className="mt-2 list-disc space-y-2 pl-5 text-base leading-relaxed">
            {summary.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        </section>
        <div className="mt-8 space-y-5 text-base leading-relaxed [&_h2]:mt-8 [&_h2]:text-lg [&_h2]:font-medium">
          {children}
        </div>
      </article>
      <Footer />
    </Screen>
  );
}
