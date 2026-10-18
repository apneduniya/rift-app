import type { Metadata } from "next";
import Link from "next/link";
import { buttonClass, Lead, Screen, Title } from "../_components/ui";

export const metadata: Metadata = { title: "You've left the family", robots: { index: false } };

/**
 * After leaving the family (ADR-0021 as built): the person is signed out, and their next sign-in
 * starts a family of their own. Public: there is no session any more.
 */
export default function LeftPage() {
  return (
    <Screen
      actions={
        <Link href="/signin" className={buttonClass.primary}>
          Sign in
        </Link>
      }
    >
      <Title>You&rsquo;ve left the family</Title>
      <Lead>
        Your own accounts and connections are still yours. Sign in again whenever you want to start
        a family of your own.
      </Lead>
    </Screen>
  );
}
