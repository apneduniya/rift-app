import { Fragment, type ReactNode } from "react";
import { Otie, OtieSays, type Pose } from "./otie";

/**
 * The page head of the approved UI (prototype `.head`, qa/layout-polish/REPORT.md): title on the
 * left, a space kept for what Otie says, and Otie peeking over the line on the right. The three
 * grid areas never overlap: wide screens put the message beside the title, narrower ones give it
 * a row under the title beside Otie, phones put it beside Otie under a full-width title.
 *
 * The title's words rise in one by one (CSS only); its accessible name is the plain title.
 */
export function PageHead({
  eyebrow,
  title,
  sub,
  actions,
  pose,
  line,
}: {
  eyebrow?: ReactNode;
  title: string;
  sub?: ReactNode;
  actions?: ReactNode;
  pose: Pose;
  line?: string | null;
}) {
  const words = title.split(/\s+/).filter(Boolean);
  return (
    <header className="otie-head">
      <div className="otie-ht">
        {eyebrow ? <p className="otie-eyebrow">{eyebrow}</p> : null}
        <h1 className="otie-title" tabIndex={-1} id="page-title" aria-label={title}>
          <span aria-hidden className="otie-words">
            {words.map((w, i) => (
              <Fragment key={i}>
                {i > 0 ? " " : null}
                <span className="w">
                  <span>{w}</span>
                </span>
              </Fragment>
            ))}
          </span>
        </h1>
        {sub ? <p className="otie-sub">{sub}</p> : null}
        {actions ? <div className="otie-hact">{actions}</div> : null}
      </div>
      <OtieSays>{line}</OtieSays>
      <Otie pose={pose} />
      <span aria-hidden className="otie-head-rule otie-rule-x" />
    </header>
  );
}
