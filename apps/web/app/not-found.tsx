import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { buttonClass } from "./_components/ui";

export const metadata: Metadata = { title: "Page not found" };

/** Any unknown URL (prototype "missing" gate). No session needed; says nothing about who exists. */
export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-[520px] flex-col justify-center px-5 py-12">
      <Image
        src="/otie/otie-think.webp"
        alt=""
        width={400}
        height={472}
        unoptimized
        className="mx-auto h-auto w-36"
      />
      <section className="mt-2 rounded-card border border-white/95 bg-white/85 p-6 shadow-float backdrop-blur-lg">
        <h1 className="font-serif text-[40px] leading-none font-normal">
          We couldn&rsquo;t find that page
        </h1>
        <p className="mt-3 text-ink-2">The link may be old, or the page was removed.</p>
        <Link href="/home" className={`${buttonClass.primary} mt-6`}>
          Go to Home
        </Link>
      </section>
    </main>
  );
}
