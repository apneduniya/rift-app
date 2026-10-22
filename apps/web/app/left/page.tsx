import type { Metadata } from "next";
import Link from "next/link";
import { GatePage } from "../_components/onboarding";
import { buttonClass } from "../_components/ui";

export const metadata: Metadata = { title: "You've left the family", robots: { index: false } };

/**
 * After leaving the family (ADR-0021 as built): the person is signed out, and their next sign-in
 * starts a family of their own. Public: there is no session any more. A gate card (row G6).
 */
export default function LeftPage() {
  return (
    <GatePage
      title="You've left the family"
      sub="Your own accounts and connections are still yours."
      pose="wave"
    >
      <p className="text-ink-2">Sign in again whenever you want to start a family of your own.</p>
      <Link href="/signin" className={`${buttonClass.primary} mt-5`}>
        Sign in
      </Link>
    </GatePage>
  );
}
