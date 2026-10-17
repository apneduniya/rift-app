import { Clock, Lock, ShieldCheck, Users } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";
import { config, googleSignIn, microsoftSignIn } from "@/lib/config";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { cleanInviteToken, previewInvite } from "@/lib/family";
import { GoogleMark } from "../../_components/google-button";
import { MicrosoftMark } from "../../_components/sign-in-buttons";
import {
  buttonClass,
  ButtonLink,
  Eyebrow,
  Group,
  Lead,
  Loading,
  MemberAvatar,
  Notice,
  Screen,
  Title,
} from "../../_components/ui";
import { accept } from "../../family/actions";
import { AskAgain } from "./ask-again";

export const metadata: Metadata = { title: "Your family invited you" };

const ERRORS: Record<string, string> = {
  in_other_family:
    "You're already in another family on Otie with other people in it, so this invite can't add you. Ask them to remove you first, then open this link again.",
  role_taken: "This family already has a co-admin. Ask for a new invite.",
  used: "This invite has already been used.",
  unknown: "This invite link doesn't work.",
};

/**
 * Flow B/C step 1 (reuses the demo's join screens): who invited you, to which family, as what,
 * and what the family shares. Accept, then sign in with Google or Microsoft, then the same steps
 * as the first parent. Expired or revoked links show their own page (Flow E6).
 */
export default function JoinPage({ params, searchParams }: PageProps<"/join/[token]">) {
  return (
    <Suspense fallback={<Loading />}>
      <Join params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function Join({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const token = cleanInviteToken((await params).token);
  const preview = token ? await previewInvite(db(), token) : null;
  const error = (await searchParams)["error"];
  const errorText = typeof error === "string" ? ERRORS[error] : undefined;

  if (!token || !preview) return <Dead title="This invite link doesn't work" />;
  if (preview.status === "used")
    return <Dead title="This invite has been used">{ERRORS["used"]}</Dead>;
  if (preview.status === "expired" || preview.status === "revoked" || error === "expired")
    return <Expired token={token} />;

  const family = preview.householdName ?? `${preview.inviterName ?? "Your"}'s family`;
  const inviter = preview.inviterName ?? "Your family";
  const coAdmin = preview.role === "co_admin";
  const signedIn = Boolean(await currentUserId());
  const c = config();

  return (
    <Screen
      actions={
        <div className="space-y-2.5">
          {signedIn ? (
            <form action={accept.bind(null, token)}>
              <button className={buttonClass.primary}>Accept invitation</button>
            </form>
          ) : (
            <>
              {googleSignIn(c) && (
                <form method="post" action={`/join/${token}/accept`}>
                  <input type="hidden" name="via" value="google" />
                  <button className={buttonClass.primary}>
                    <GoogleMark />
                    Accept with Google
                  </button>
                </form>
              )}
              {microsoftSignIn(c) && (
                <form method="post" action={`/join/${token}/accept`}>
                  <input type="hidden" name="via" value="microsoft" />
                  <button className={buttonClass.secondary}>
                    <MicrosoftMark />
                    Accept with Microsoft
                  </button>
                </form>
              )}
            </>
          )}
          <p className="text-center text-[13px] text-muted">
            Next: send Otie one WhatsApp message from your own phone.
          </p>
        </div>
      }
    >
      <Eyebrow>{coAdmin ? "A family invitation" : "Your family invited you"}</Eyebrow>
      <Title>You belong here, {preview.inviteeName}.</Title>
      <Lead>
        {inviter} invited you to {family} as {coAdmin ? "co-admin" : "a child member"}.
      </Lead>
      {errorText && (
        <Notice role="alert" className="mt-6">
          {errorText}
        </Notice>
      )}
      <div className="mt-8 rounded-2xl bg-cream/60 p-5 text-center">
        <div className="flex justify-center -space-x-2">
          {preview.memberNames.slice(0, 5).map((n, i) => (
            <MemberAvatar key={`${n}-${i}`} name={n} colour={null} />
          ))}
        </div>
        <p className="mt-3 text-lg font-semibold">{family}</p>
        <p className="text-[14px] text-muted">
          A chat with Otie for each of you. A shared space for everyone.
        </p>
      </div>
      <Group as="ul" className="mt-6">
        <li className="flex gap-3 p-4">
          {coAdmin ? (
            <ShieldCheck aria-hidden className="mt-0.5 size-5 shrink-0 text-accent" />
          ) : (
            <Users aria-hidden className="mt-0.5 size-5 shrink-0 text-accent" />
          )}
          <div>
            <h2 className="text-base font-medium">
              {coAdmin ? "You'll help run the family" : "Your own chat with Otie"}
            </h2>
            <p className="text-[14px] leading-relaxed text-muted">
              {coAdmin
                ? "Invite the children, manage the family pages and approve what Otie does for the family. Your own accounts stay yours."
                : "Ask about your homework and deadlines. Your parents see your School page, not your chat."}
            </p>
          </div>
        </li>
        <li className="flex gap-3 p-4">
          <Lock aria-hidden className="mt-0.5 size-5 shrink-0 text-accent" />
          <div>
            <h2 className="text-base font-medium">What the family shares</h2>
            <p className="text-[14px] leading-relaxed text-muted">
              Family Week, school and trip pages. Each person&rsquo;s chat stays private, and you
              choose what the family sees from your accounts.
            </p>
          </div>
        </li>
      </Group>
    </Screen>
  );
}

function Dead({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <Screen actions={<ButtonLink href="/">Back to Otie</ButtonLink>}>
      <Title>{title}</Title>
      <Lead>{children ?? "Ask the person who invited you for a new link."}</Lead>
    </Screen>
  );
}

function Expired({ token }: { token: string }) {
  return (
    <Screen
      actions={
        <>
          <AskAgain token={token} />
          <ButtonLink href="/" variant="quiet" className="mt-2 w-full">
            Back to Otie
          </ButtonLink>
        </>
      }
    >
      <Eyebrow>Invitation expired</Eyebrow>
      <Title>Let&rsquo;s get you a fresh start.</Title>
      <Lead>
        This invitation has expired or has been replaced. Your family admin can send you a new one.
      </Lead>
      <Notice className="mt-8">
        <span className="flex gap-2.5">
          <Clock aria-hidden className="mt-0.5 size-4 shrink-0" />
          Invite links expire after 7 days. An expired link never creates a new family.
        </span>
      </Notice>
    </Screen>
  );
}
