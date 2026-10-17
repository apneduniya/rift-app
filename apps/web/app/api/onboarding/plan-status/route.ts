import { type NextRequest, NextResponse } from "next/server";
import { currentUserId } from "@/lib/dal";
import { db } from "@/lib/db";
import { getProgress } from "@/lib/onboarding";
import { pollPlan } from "@/lib/plan";
import { currentStep } from "@/lib/steps";

/** S6 polls this while the person signs in on the provider's page. Read-only apart from recording the connected plan. */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const userId = await currentUserId();
  if (!userId) return NextResponse.json({ error: "signed out" }, { status: 401 });
  const progress = await getProgress(db(), userId);
  if (!progress || currentStep(progress) !== "ai") return NextResponse.json({ kind: "moved_on" });
  const provider = request.nextUrl.searchParams.get("provider");
  if (provider !== "claude" && provider !== "codex")
    return NextResponse.json({ error: "bad provider" }, { status: 400 });
  return NextResponse.json(await pollPlan(userId, provider), {
    headers: { "cache-control": "no-store" },
  });
}
