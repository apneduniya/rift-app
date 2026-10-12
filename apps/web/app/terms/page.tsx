import type { Metadata } from "next";
import { LegalPage } from "../_components/legal";

export const metadata: Metadata = { title: "Terms" };

export default function TermsPage() {
  return (
    <LegalPage
      title="Terms of use"
      version="Draft 0.1 · 12 October 2026"
      summary={[
        "Rift is in a closed beta: it may change, pause or make mistakes. Check anything important.",
        "Rift runs on your own Claude or ChatGPT plan, so that plan's terms and limits apply too.",
        "Rift asks before it sends, books or changes anything on your behalf.",
        "Use Rift for yourself and your family, not to spam or harm anyone.",
        "You can stop using Rift and delete your account at any time.",
      ]}
    >
      <h2>The beta</h2>
      <p>
        Rift is offered by invitation while we test it. Features may change and the service may be
        unavailable at times, including if WhatsApp access is interrupted; we will email you if so.
      </p>
      <h2>Your AI plan</h2>
      <p>
        You connect your own Claude or ChatGPT plan by signing in on the provider&rsquo;s own page.
        Rift never sees your password. Your use is subject to the provider&rsquo;s terms, and
        Rift&rsquo;s work counts towards your plan&rsquo;s usage limits.
      </p>
      <h2>Acceptable use</h2>
      <p>
        Don&rsquo;t use Rift to message people who haven&rsquo;t agreed to hear from you, to break
        the law, or to try to reach other people&rsquo;s data.
      </p>
      <h2>Ending</h2>
      <p>You can delete your account any time from chat or this site.</p>
    </LegalPage>
  );
}
