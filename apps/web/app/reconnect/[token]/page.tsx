import { schema, withUser } from "@rift/db";
import { and, eq, inArray } from "drizzle-orm";
import { Check, MessageCircle } from "lucide-react";
import type { Metadata } from "next";
import Image from "next/image";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import type { Provider } from "@/lib/box";
import { linkOwner, readPlanLink, someoneElse } from "@/lib/chat-connect";
import { config } from "@/lib/config";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { whatsAppLink } from "@/lib/onboarding";
import {
  buttonClass,
  Card,
  Group,
  Lead,
  Loading,
  LogoTile,
  Notice,
  Screen,
  Title,
} from "../../_components/ui";
import { reconnectCode, reconnectStart, reconnectStatus } from "../actions";
import { ReconnectRow } from "./reconnect-rows";

export const metadata: Metadata = { title: "Reconnect your AI", robots: { index: false } };

/** Connect starts the family's box when it is stopped (up to 90 s) before Claude's sign-in. */
export const maxDuration = 300;

const PROVIDERS: Array<{
  id: Provider;
  product: string;
  company: string;
  logo: [string, number, number];
}> = [
  {
    id: "claude",
    product: "Claude",
    company: "Anthropic",
    logo: ["/logos/anthropic-symbol.svg", 22, 15],
  },
  {
    id: "codex",
    product: "ChatGPT",
    company: "OpenAI",
    logo: ["/logos/openai-blossom.svg", 40, 40],
  },
];

/**
 * "Reconnect your AI" from a link Otie sent in chat after it was signed out (ADR-0019 chat links).
 * The signed link stands in for a session; the sign-in itself is the onboarding one. The page says
 * whose Otie it is (first name, last two digits of their WhatsApp number), and someone signed in
 * to the portal as another person is turned away (OT-011).
 */
export default function ReconnectPage(props: PageProps<"/reconnect/[token]">) {
  return (
    <Suspense fallback={<Loading />}>
      <Reconnect {...props} />
    </Suspense>
  );
}

async function Reconnect({ params, searchParams }: PageProps<"/reconnect/[token]">) {
  const { token } = await params;
  const claims = readPlanLink(token);
  if (!claims) redirect("/connected?state=expired");
  if (someoneElse(claims, await currentUserId())) redirect("/connected?state=not-yours");
  const sp = await searchParams;
  const owner = await linkOwner(db(), claims.userId);
  const own = await withUser(db(), claims.userId, (tx) =>
    tx
      .select({ provider: schema.aiPlans.provider, status: schema.aiPlans.status })
      .from(schema.aiPlans)
      .where(
        and(
          eq(schema.aiPlans.ownerUserId, claims.userId),
          inArray(schema.aiPlans.status, ["connected", "signed_out"]),
        ),
      ),
  );
  const connected = own.filter((p) => p.status === "connected");
  // With two plans, the other one connected doesn't mean this one is back: offer the signed-out
  // ones (or both, when neither is known).
  const signedOut = own.filter((p) => p.status === "signed_out").map((p) => p.provider);
  const rows = signedOut.length > 0 ? PROVIDERS.filter((p) => signedOut.includes(p.id)) : PROVIDERS;
  const c = config();
  const back = whatsAppLink({ riftNumber: c.whatsappNumber, simUrl: c.waSimUrl });

  if (connected.length > 0 && signedOut.length === 0) {
    return (
      <Screen
        actions={
          <a href={back} className={buttonClass.primary}>
            <MessageCircle aria-hidden className="size-5" />
            Back to WhatsApp
          </a>
        }
      >
        <Card className="otie-in">
          <span
            aria-hidden
            className="mb-6 flex size-12 items-center justify-center rounded-full bg-ok-bg text-ok"
          >
            <Check className="size-6" strokeWidth={2.5} />
          </span>
          <Title>You&rsquo;re reconnected</Title>
          <Lead>
            Otie has messaged you on WhatsApp and is answering anything you sent meanwhile.
          </Lead>
        </Card>
      </Screen>
    );
  }

  const ineligible = typeof sp["ineligible"] === "string" ? sp["ineligible"] : null;
  return (
    <Screen>
      <Card className="otie-in">
        <Title>Reconnect your AI</Title>
        <Lead>
          {owner.firstName ? `${owner.firstName}’s Otie` : "Otie"}
          {owner.lastDigits ? ` (WhatsApp number ending ${owner.lastDigits})` : ""} was signed out
          of its AI account. Sign in again to carry on.
        </Lead>
        <p className="mt-4 text-[15px] leading-relaxed text-muted">
          Only sign in if that&rsquo;s you. If someone sent you this link, close this page.
        </p>
      </Card>
      {ineligible && (
        <Notice role="alert" className="mt-6">
          That account is on a free plan. Otie needs a paid Claude or ChatGPT plan.
        </Notice>
      )}
      <Group className="mt-8">
        {rows.map((p) => (
          <section key={p.id} aria-labelledby={`card-${p.id}`} className="p-4">
            <ReconnectRow
              token={token}
              provider={p.id}
              start={reconnectStart.bind(null, token)}
              submitCode={reconnectCode.bind(null, token)}
              status={reconnectStatus.bind(null, token)}
            >
              <LogoTile>
                <Image src={p.logo[0]} alt="" width={p.logo[1]} height={p.logo[2]} />
              </LogoTile>
              <div className="min-w-0 flex-auto">
                <h2 id={`card-${p.id}`}>
                  <span className="block text-base leading-snug font-medium">{p.product}</span>{" "}
                  <span className="block text-[14px] leading-snug text-muted">by {p.company}</span>
                </h2>
              </div>
            </ReconnectRow>
          </section>
        ))}
      </Group>
    </Screen>
  );
}
