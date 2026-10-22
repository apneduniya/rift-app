# ADR-0013: Instrument with OpenTelemetry from day one and turn every agent bug into an eval

- **Status:** Proposed
- **Date:** 2026-10-11
- **Deciders:** Adarsh

## Context

An always-on agent fails quietly: a reminder that never fires, a fact extracted wrong, a brief that nags. Competitor tests found exactly these failures (Folk's reminder never arrived; Luzia's was 40 s late). The lecture describes the flywheel: every agent mistake becomes an eval, the harness or prompt is fixed, the eval proves it, then ship. Rift pays for inference, so cost per user must be visible.

## Decision

1. **Tracing:** OpenTelemetry SDK in all three services, following the OpenTelemetry GenAI semantic conventions for model calls; one trace per turn/workflow across gateway → worker → model → tools → outbox. Content (prompts, messages) is **not** exported to third-party backends by default; traces carry ids, token counts, latencies and costs.
2. **Backends (beta):** traces and metrics to a managed OpenTelemetry backend chosen in the M0 spike (candidates: AWS X-Ray/CloudWatch, Grafana Cloud); errors to Sentry with PII scrubbing; structured JSON logs (pino) with user ids hashed.
3. **LLM transcripts for debugging** are stored in our own Postgres (RLS-protected, 30-day retention) and viewable only by on-call engineers with a logged reason — never shipped to an external LLM-observability SaaS without a DPA and founder approval.
4. **Product SLO dashboards:** reply latency, reminder punctuality, delivery success per number, prompt-cache hit rate, cost per weekly active user, proactive acted-on vs muted rate, approval outcomes.
5. **Evals (`packages/evals`):**
   - Datasets: scripted conversations with expected tool calls and outcomes; memory extraction set; injection set; notification-gate set ("should this interrupt?").
   - Runners: deterministic checks first; model-graded checks with pinned rubric and judge model where needed.
   - CI: smoke subset on every PR; full suite nightly and before any model or prompt change.
   - **Rule:** every production agent bug gets a failing eval before its fix merges.
   - **Shape** (from OpenInstinct's `evals/`): deterministic assertions before model-graded ones; injection canaries in emails, pages and group messages; an isolated database per eval run; a fixed browser benchmark (≈10 real sites, scripted tasks) compared A/B before any browser or model change. Unlike OpenInstinct, evals run in CI (smoke on PR, full nightly) so they cannot go stale.

## As built (2026-10-22)

- `packages/evals` exists with the injection set and three deterministic evals (fence, outward actions and the action policy, own-WhatsApp scope) plus one live-model eval, skipped without `OTIE_EVAL_LIVE=1` and an API key. Run: `pnpm evals` ([conventions §6](../engineering/conventions.md#6-testing)).
- CI runs the deterministic evals on every PR and push to `launch`/`main` (`.github/workflows/e2e.yml`), outside `pnpm check`. The nightly full suite, model-graded checks, memory extraction and notification-gate sets are not built.
- Alerting is CloudWatch to SNS email (ADR-0012 as built, [ops-runbook.md](../engineering/ops-runbook.md#alerting)); OpenTelemetry tracing and Sentry are not built.

## Consequences

- Positive: regressions caught before users; cost visible; the eval set becomes Rift's moat as models change.
- Negative: eval maintenance is ongoing work; budgeted as part of every feature.

## References

- Lecture: "inner loop / outer loop" eval flywheel, Stanford CS146S, 2026-10-09
- [OpenTelemetry GenAI semantic conventions](https://opentelemetry.io/docs/specs/semconv/gen-ai/)
