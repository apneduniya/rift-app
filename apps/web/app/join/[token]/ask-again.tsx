"use client";

import { useState, useTransition } from "react";
import { buttonClass } from "../../_components/ui";
import { askAgain } from "../../family/actions";

/**
 * Flow E6: "Ask for a new invitation" tells the parent who sent it, in their own WhatsApp chat.
 * Once per invite; the answer is the same whether or not a message could go out.
 */
export function AskAgain({ token }: { token: string }) {
  const [asked, setAsked] = useState(false);
  const [pending, start] = useTransition();
  if (asked)
    return (
      <p role="status" className="rounded-xl bg-ok-bg px-4 py-3 text-[15px] text-ok">
        We&rsquo;ve asked the parent who invited you. They can send you a new link from WhatsApp.
      </p>
    );
  return (
    <button
      className={buttonClass.primary}
      disabled={pending}
      onClick={() =>
        start(async () => {
          await askAgain(token);
          setAsked(true);
        })
      }
    >
      Ask for a new invitation
    </button>
  );
}
