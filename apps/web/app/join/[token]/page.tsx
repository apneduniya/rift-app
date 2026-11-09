import { Clock, Lock, Mail, ShieldCheck, Users } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";
import { config, googleSignIn, microsoftSignIn } from "@/lib/config";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { emailSignIn } from "@/lib/email-signin";
import { joinSignIns, type SignInVia } from "@/lib/join-signin";
import { cleanInviteToken, previewInvite } from "@/lib/family";
import { GoogleMark } from "../../_components/google-button";
import { MicrosoftMark } from "../../_components/sign-in-buttons";
import { GatePage } from "../../_components/onboarding";
import {
  buttonClass,
  ButtonLink,
  Group,
  Loading,
  MemberAvatar,
  Notice,
} from "../../_components/ui";
import { accept } from "../../family/actions";
import { AskAgain } from "./ask-again";

export const metadata: Metadata = { title: "Your family invited you" };

const ERRORS: Record<string, string> = {
  in_other_family:
    "You're already in another family on Otie with other people in it, so this invite can't add you. Ask them to remove you first, then open this link again.",
  family_full:
    "This family is full on Otie: 12 people with their own chat. Ask them to make room, then open this link again.",
  used: "This invite has already been used.",
  unknown: "This invite link doesn't work.",
};

/**
 * Flow B/C step 1, as a gate card with Otie waving (integration doc §7): who invited you, to
 * which family, as what, and what the family shares. Accept, then sign in with Google, Microsoft
 * or email (whichever the portal has; OT-058), then the same steps as the first parent. Expired or revoked links show their own
 * page (Flow E6).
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
  const adult = preview.role === "adult";
  const signedIn = Boolean(await currentUserId());
  const c = config();
  const ways = joinSignIns({
    google: googleSignIn(c),
    microsoft: microsoftSignIn(c),
    email: emailSignIn(),
  });

  return (
    <GatePage
      eyebrow={coAdmin ? "A family invitation" : "Your family invited you"}
      title={`You belong here, ${preview.inviteeName}.`}
      sub={`${inviter} invited you to ${family} as ${coAdmin ? "co-admin" : adult ? "an adult member" : "a child member"}.`}
      pose="wave"
      line={`Hi, ${preview.inviteeName}. I'm Otie.`}
    >
      {errorText && (
        <Notice role="alert" className="mb-5">
          {errorText}
        </Notice>
      )}
      <div className="flex items-center gap-3">
        <div className="flex -space-x-2">
          {preview.memberNames.slice(0, 5).map((n, i) => (
            <MemberAvatar key={`${n}-${i}`} name={n} colour={null} />
          ))}
        </div>
        <div className="min-w-0">
          <p className="truncate text-[16px] font-semibold">{family}</p>
          <p className="text-[14px] text-muted">
            A chat with Otie for each of you. A shared space for everyone.
          </p>
        </div>
      </div>
      <Group as="ul" className="mt-5">
        <li className="flex gap-3 p-4">
          {coAdmin ? (
            <ShieldCheck aria-hidden className="mt-0.5 size-5 shrink-0 text-accent" />
          ) : (
            <Users aria-hidden className="mt-0.5 size-5 shrink-0 text-accent" />
          )}
          <div>
            <h2 className="text-[16px] font-semibold">
              {coAdmin ? "You'll help run the family" : "Your own chat with Otie"}
            </h2>
            <p className="text-[14px] leading-relaxed text-muted">
              {coAdmin
                ? "Invite the children, manage the family pages and approve what Otie does for the family. Your own accounts stay yours."
                : adult
                  ? "Ask about your week, mail and plans. Nobody else in the family can open your chat, and your accounts stay yours."
                  : "Ask about your homework and deadlines. Your parents see your School page, not your chat."}
            </p>
          </div>
        </li>
        <li className="flex gap-3 p-4">
          <Lock aria-hidden className="mt-0.5 size-5 shrink-0 text-accent" />
          <div>
            <h2 className="text-[16px] font-semibold">What the family shares</h2>
            <p className="text-[14px] leading-relaxed text-muted">
              Family Week, school and trip pages. Each person&rsquo;s chat stays private, and you
              choose what the family sees from your accounts.
            </p>
          </div>
        </li>
      </Group>
      <div className="mt-6 space-y-2.5">
        {signedIn ? (
          <form action={accept.bind(null, token)}>
            <button className={buttonClass.primary}>Accept invitation</button>
          </form>
        ) : ways.length > 0 ? (
          ways.map((via, i) => (
            <form key={via} method="post" action={`/join/${token}/accept`}>
              <input type="hidden" name="via" value={via} />
              <button className={i === 0 ? buttonClass.primary : buttonClass.secondary}>
                {ACCEPT[via].mark}
                {ACCEPT[via].label}
              </button>
            </form>
          ))
        ) : (
          // Never a page without a way on (OT-058).
          <Notice role="alert">
            Signing in isn&rsquo;t available right now, so this invite can&rsquo;t be accepted yet.
            Please ask {inviter} to let us know, and try the link again later.
          </Notice>
        )}
        <p className="text-center text-[13px] text-muted">
          Next: send Otie one WhatsApp message from your own phone.
        </p>
      </div>
    </GatePage>
  );
}

const ACCEPT: Record<SignInVia, { label: string; mark: React.ReactNode }> = {
  google: { label: "Accept with Google", mark: <GoogleMark /> },
  microsoft: { label: "Accept with Microsoft", mark: <MicrosoftMark /> },
  email: { label: "Accept with email", mark: <Mail aria-hidden className="size-5" /> },
};

function Dead({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <GatePage
      title={title}
      sub={children ?? "Ask the person who invited you for a new link."}
      pose="think"
    >
      <ButtonLink href="/">Back to Otie</ButtonLink>
    </GatePage>
  );
}

function Expired({ token }: { token: string }) {
  return (
    <GatePage
      eyebrow="Invitation expired"
      title="Let's get you a fresh start."
      sub="This invitation has expired or has been replaced. A parent in your family can send you a new one."
      pose="think"
    >
      <Notice>
        <span className="flex gap-2.5">
          <Clock aria-hidden className="mt-0.5 size-4 shrink-0" />
          Invite links expire after 7 days. An expired link never creates a new family.
        </span>
      </Notice>
      <div className="mt-5">
        <AskAgain token={token} />
        <ButtonLink href="/" variant="quiet" className="mt-2 w-full">
          Back to Otie
        </ButtonLink>
      </div>
    </GatePage>
  );
}
