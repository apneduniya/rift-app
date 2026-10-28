import type { ReactNode } from "react";
import { parseWhatsApp, type Span } from "../shared/whatsapp-text.js";

/** A message's text with WhatsApp's formatting; `leaf` decorates plain runs (mentions). */
export function RichText({ text, leaf }: { text: string; leaf: (text: string) => ReactNode }) {
  return <>{render(parseWhatsApp(text), leaf)}</>;
}

function render(spans: Span[], leaf: (text: string) => ReactNode): ReactNode[] {
  return spans.map((s, i) => {
    switch (s.kind) {
      case "text":
        return <span key={i}>{leaf(s.text)}</span>;
      case "link":
        return (
          <a key={i} className="link" href={s.href} target="_blank" rel="noreferrer noopener">
            {s.text}
          </a>
        );
      case "code":
        return (
          <code key={i} className="code">
            {s.text}
          </code>
        );
      case "mono":
        return (
          <code key={i} className="mono">
            {s.text}
          </code>
        );
      case "bold":
        return <strong key={i}>{render(s.children, leaf)}</strong>;
      case "italic":
        return <em key={i}>{render(s.children, leaf)}</em>;
      case "strike":
        return <s key={i}>{render(s.children, leaf)}</s>;
    }
  });
}
