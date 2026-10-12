import type { Metadata } from "next";
import { Suspense } from "react";
import { buttonClass, Footer, Lead, Loading, Screen, Title } from "../../_components/ui";

export const metadata: Metadata = { title: "Stop reminders" };

/** The "Stop reminders" link from a setup reminder email: one button, nothing on page load. */
export default function UnsubscribePage({ searchParams }: PageProps<"/email/unsubscribe">) {
  return (
    <Suspense fallback={<Loading />}>
      <Unsubscribe searchParams={searchParams} />
    </Suspense>
  );
}

async function Unsubscribe({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  if (sp["done"] === "1")
    return (
      <Screen>
        <Title>Reminders stopped</Title>
        <Lead>We won&rsquo;t email you about finishing setup again.</Lead>
        <Footer />
      </Screen>
    );
  const t = typeof sp["t"] === "string" ? sp["t"] : "";
  return (
    <Screen>
      <Title>Stop setup reminders?</Title>
      <Lead>We&rsquo;ll stop emailing you about finishing your Rift setup.</Lead>
      <form
        action={`/api/email/unsubscribe?${new URLSearchParams({ t }).toString()}`}
        method="post"
        className="mt-8"
      >
        <input type="hidden" name="from" value="page" />
        <button className={buttonClass.primary}>Stop reminders</button>
      </form>
      <Footer />
    </Screen>
  );
}
