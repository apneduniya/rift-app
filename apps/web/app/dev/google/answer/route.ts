import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { config } from "@/lib/config";
import { CALLBACK_PATH, encodeFakeCode } from "@/lib/google";
import { MICROSOFT_CALLBACK_PATH } from "@/lib/microsoft";

/**
 * Development only: the fake sign-in screen's answer, as a plain form POST answered with a
 * redirect to the Google or Microsoft callback (like the real ones). Refused unless that fake is on.
 */
const Answer = z.object({
  state: z.string().min(8).max(200),
  name: z.string().trim().min(1).max(60),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9._-]+@example\.com$/),
});

export async function POST(request: Request): Promise<NextResponse> {
  const c = config();
  const form = await request.formData();
  const microsoft = form.get("provider") === "microsoft";
  if (microsoft ? !c.fakeMicrosoft : !c.fakeGoogle)
    return new NextResponse("Not found", { status: 404 });
  const state = z.string().min(8).max(200).safeParse(form.get("state"));
  if (!state.success) return new NextResponse("Bad request", { status: 400 });
  const back = new URLSearchParams({ state: state.data });
  if (form.get("decision") === "cancel") {
    back.set("error", "access_denied");
  } else {
    const a = Answer.safeParse({
      state: form.get("state"),
      name: form.get("name"),
      email: form.get("email"),
    });
    if (!a.success)
      return new NextResponse("Use a name and an @example.com email", { status: 400 });
    back.set(
      "code",
      encodeFakeCode({
        sub: fakeSubject(a.data.email),
        email: a.data.email,
        name: a.data.name,
        ...(form.get("unverified") === "1" ? { unverified: true } : {}),
      }),
    );
  }
  const callback = microsoft ? MICROSOFT_CALLBACK_PATH : CALLBACK_PATH;
  return NextResponse.redirect(new URL(`${callback}?${back.toString()}`, c.publicUrl), 303);
}

/** A stable fake Google id per fictional email, so signing in again finds the same person. */
function fakeSubject(email: string): string {
  return `fake-${createHash("sha256").update(email).digest("hex").slice(0, 20)}`;
}
