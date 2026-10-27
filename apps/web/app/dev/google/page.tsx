import { UserRound } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { config } from "@/lib/config";
import { Loading } from "../../_components/ui";

export const metadata: Metadata = { title: "Fake sign-in (development)" };

/** Fictional people only (AGENTS.md): example.com addresses, no real names or numbers. */
const PEOPLE = [
  { name: "Maya Tan", email: "maya.tan@example.com" },
  { name: "Wei Lim", email: "wei.lim@example.com" },
  { name: "Anika Rao", email: "anika.rao@example.com" },
];

/**
 * Development stand-in for Google's and Microsoft's account pickers (sign-in only), so the whole
 * sign-up runs locally without them (RIFT_DEV_FAKE_GOOGLE=1 / RIFT_DEV_FAKE_MICROSOFT=1, or no
 * client id). `?provider=microsoft` plays Microsoft. Not available when the real one is configured.
 */
export default function FakeGooglePage({ searchParams }: PageProps<"/dev/google">) {
  return (
    <Suspense fallback={<Loading />}>
      <FakeGoogle searchParams={searchParams} />
    </Suspense>
  );
}

async function FakeGoogle({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const microsoft = sp["provider"] === "microsoft";
  const c = config();
  if (microsoft ? !c.fakeMicrosoft : !c.fakeGoogle) notFound();
  const state = typeof sp["state"] === "string" ? sp["state"] : "";
  const brand = microsoft ? "Microsoft" : "Google";

  return (
    <div className="min-h-dvh bg-[#f0f4f9] px-4 py-8 md:py-16">
      <div className="mx-auto max-w-[448px] rounded-[28px] bg-white p-6 md:p-9">
        <p className="text-sm font-medium text-[#1f1f1f]">
          <span className="rounded bg-[#fde7e9] px-1.5 py-0.5 text-xs text-[#b3261e]">DEV</span>{" "}
          Fake {brand} · no real account is used
        </p>
        <>
          <h1 className="mt-5 text-2xl text-[#1f1f1f]">Choose an account</h1>
          <p className="mt-1 text-base text-[#444746]">to continue to Otie</p>
          <ul className="mt-5 divide-y divide-[#e3e3e3] border-y border-[#e3e3e3]">
            {PEOPLE.map((p) => (
              <li key={p.email}>
                <form action="/dev/google/answer" method="post">
                  <input type="hidden" name="state" value={state} />
                  <input type="hidden" name="provider" value={microsoft ? "microsoft" : "google"} />
                  <input type="hidden" name="name" value={p.name} />
                  <input type="hidden" name="email" value={p.email} />
                  <button
                    name="decision"
                    value="allow"
                    className="flex min-h-16 w-full items-center gap-3 px-2 text-left hover:bg-[#f8fafd]"
                  >
                    <span
                      aria-hidden
                      className="flex size-9 items-center justify-center rounded-full bg-[#e8f0fe] text-[#0b57d0]"
                    >
                      <UserRound className="size-5" strokeWidth={1.75} />
                    </span>
                    <span>
                      <span className="block text-[15px] font-medium text-[#1f1f1f]">{p.name}</span>
                      <span className="block text-sm text-[#444746]">{p.email}</span>
                    </span>
                  </button>
                </form>
              </li>
            ))}
          </ul>
          <form action="/dev/google/answer" method="post" className="mt-5 space-y-2">
            <input type="hidden" name="state" value={state} />
            <input type="hidden" name="provider" value={microsoft ? "microsoft" : "google"} />
            <p className="text-sm font-medium text-[#1f1f1f]">Use another fictional account</p>
            <label className="block text-sm text-[#444746]">
              Name
              <input
                name="name"
                required
                className="mt-1 block min-h-11 w-full rounded-lg border border-[#c4c7c5] px-3 text-base"
              />
            </label>
            <label className="block text-sm text-[#444746]">
              Email (must end in @example.com)
              <input
                name="email"
                type="email"
                required
                pattern="[A-Za-z0-9._\-]+@example\.com"
                className="mt-1 block min-h-11 w-full rounded-lg border border-[#c4c7c5] px-3 text-base"
              />
            </label>
            <label className="flex min-h-11 items-center gap-2 text-sm text-[#444746]">
              <input type="checkbox" name="unverified" value="1" />
              {brand} doesn&rsquo;t vouch for this email (unverified: it never links accounts)
            </label>
            <div className="flex justify-between pt-2">
              <button
                name="decision"
                value="cancel"
                formNoValidate
                className="min-h-11 rounded-full px-4 text-sm font-medium text-[#0b57d0]"
              >
                Cancel
              </button>
              <button
                name="decision"
                value="allow"
                className="min-h-11 rounded-full bg-[#0b57d0] px-5 text-sm font-medium text-white"
              >
                Next
              </button>
            </div>
          </form>
        </>
      </div>
    </div>
  );
}
