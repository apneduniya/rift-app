"use client";

import { useEffect, useState } from "react";
import { useFormStatus } from "react-dom";
import { buttonClass } from "../../../_components/ui";

/**
 * Continue stays disabled until the page has hydrated. Tapped earlier, the browser would post the
 * form natively and the Server Action's redirect to Composio would be a redirect after a form
 * submission, which `form-action 'self'` blocks in Chromium. After hydration Next.js navigates to
 * it instead (review bot on #77).
 */
export function ContinueButton() {
  const [ready, setReady] = useState(false);
  const { pending } = useFormStatus();
  useEffect(() => setReady(true), []);
  return (
    <button type="submit" disabled={!ready || pending} className={buttonClass.primary}>
      Continue
    </button>
  );
}
