import { join } from "node:path";
import { type Boxes, boxHeaders, boxUrl } from "@rift/box-manager";
import { type Database, schema, withUser } from "@rift/db";
import {
  REVIEW_TIMEOUT_MS,
  type ReviewAnswer,
  type StepReviewer,
  type TurnClaims,
} from "@rift/tools";
import { eq } from "drizzle-orm";
import { z } from "zod";

/**
 * The browsing reviewer's call into the person's own box (ADR-0036, amendment): `POST /review`
 * on the plan, sign-in and folder their turn runs on (the turn's provider, the box manager's
 * `forTurn`, `members/<id>` or `groups/<id>`), so it counts against the same plan. The box picks
 * the model (Claude `haiku`; Codex `BOX_REVIEW_MODEL_CODEX`). Everything, the box lookup
 * included, has `REVIEW_TIMEOUT_MS`; any failure is a code, which the hook treats as `ask`.
 * Never logs the prompt or the answer.
 */
export interface BoxReviewerOptions {
  db: Database;
  boxes: Pick<Boxes, "forTurn">;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

const Answer = z.union([
  z.object({ ok: z.literal(true), text: z.string().max(2_000) }),
  z.object({ ok: z.literal(false), code: z.string().regex(/^[a-z_]{1,40}$/) }),
]);

export function boxReviewer(o: BoxReviewerOptions): (claims: TurnClaims) => StepReviewer {
  const f = o.fetch ?? fetch;
  const timeoutMs = o.timeoutMs ?? REVIEW_TIMEOUT_MS;
  return (claims) => async (system, prompt) => {
    const deadline = AbortSignal.timeout(timeoutMs);
    const call = async (): Promise<ReviewAnswer> => {
      const [turn] = await withUser(o.db, claims.userId, (tx) =>
        tx
          .select({ provider: schema.turns.provider })
          .from(schema.turns)
          .where(eq(schema.turns.id, claims.turnId)),
      );
      const provider = turn?.provider;
      if (provider !== "claude" && provider !== "codex") return { ok: false, code: "no_turn" };
      const target = await o.boxes.forTurn(claims.userId, provider);
      if (!target) return { ok: false, code: "no_plan" };
      const folder =
        claims.scope.kind === "group"
          ? join("groups", claims.scope.groupId)
          : join("members", claims.userId);
      const r = await f(boxUrl(target.endpoint, "/review"), {
        method: "POST",
        headers: { ...boxHeaders(target.endpoint), "content-type": "application/json" },
        body: JSON.stringify({
          provider,
          account: target.account,
          cwd: join(target.endpoint.workspaceRoot, folder),
          system,
          prompt,
          // The CLI stops a second before the toolhost gives up, so its answer can still arrive.
          timeoutMs: Math.max(500, timeoutMs - 1_000),
        }),
        signal: deadline,
      });
      if (!r.ok) {
        await r.body?.cancel();
        return { ok: false, code: `http_${r.status}` };
      }
      const body = Answer.safeParse(await r.json());
      return body.success ? body.data : { ok: false, code: "bad_answer" };
    };
    const timedOut = new Promise<ReviewAnswer>((resolve) =>
      deadline.addEventListener("abort", () => resolve({ ok: false, code: "timeout" })),
    );
    return Promise.race([call(), timedOut]).catch((): ReviewAnswer => ({
      ok: false,
      code: deadline.aborted ? "timeout" : "error",
    }));
  };
}
