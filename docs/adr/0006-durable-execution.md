# ADR-0006: Use DBOS Transact on Postgres for workflows, queues and per-user schedules

- **Status:** Accepted (Harshith, 2026-10-11)
- **Date:** 2026-10-11
- **Deciders:** Harshith
- **Notion record:** to be logged
- **Related:** ADR-0004, ADR-0007; RIFT-28 (morning brief), RIFT-39 (routines), RIFT-48 (pre-meeting nudge)

## Context

Rift's work is long-running and event-driven: multi-step agent turns, per-user routines in the user's time zone, nudges that sleep until 15 minutes before a meeting and must move when the meeting moves, approvals that wait hours for a reply, and connector syncs that must not double-apply. The lecture's key infrastructure point: use a **durable workflow** (resume at the failed step) rather than a **job queue** (replay from the start), which xAI does with Temporal.

Verified on 2026-10-11 from DBOS docs: schedules are stored in Postgres and can be created, paused, resumed and deleted at runtime, one per customer if needed; `cronTimezone` takes an IANA zone; `automaticBackfill` replays missed runs; queues support concurrency limits; a `DBOSClient` can enqueue workflows from other services. pg-boss (MIT) also supports per-schedule `tz` but is a job queue, not a workflow engine.

## Decision drivers

1. Resume exactly at the failed step (no duplicate sends, no duplicate calendar writes).
2. Per-user cron in IANA time zones, created and changed at runtime.
3. Durable sleep and wait-for-signal (approvals, nudges).
4. No new infrastructure for a beta: run on the Postgres we already have.
5. Permissive licence.

## Options considered

| Option | Pros | Cons |
|---|---|---|
| **DBOS Transact (MIT)** | Library, not a cluster; Postgres-backed workflows, steps, queues, schedules, durable sleep, messaging | Younger than Temporal; smaller community (1.4k stars) |
| pg-boss (+ DBOS) | Mature queue, `tz` cron | Two systems; job-queue semantics for the core loop |
| Temporal | Gold standard (used by xAI) | Operate a cluster or pay Temporal Cloud; heavy for a beta |
| Trigger.dev / Inngest | Good DX | Extra service; Inngest server is SSPL |
| BullMQ | Mature | Adds Redis; queue semantics only |

## Decision

Use **DBOS Transact (TypeScript)** as the single durable-execution layer, with its system tables in the same RDS instance (separate schema).

- **Workflows:** agent turn, sub-agents, routine run, connector sync, approval, nudge, memory extraction, compaction, account deletion.
- **Steps:** every model call, tool call and external write is a step with an idempotency key.
- **Queues:**
  - `turns` — per-user concurrency 1 (partitioned by user id), user messages priority 0, events 1, routines 2.
  - `sync`, `extract`, `outbound-maintenance` — bounded global concurrency.
- **Schedules:** one DBOS schedule per active routine (`routine:{id}`), `cronTimezone` = user's zone, `automaticBackfill: true` for routines where late is better than never (briefs), off for time-sensitive ones (nudges).
- **Nudges:** a workflow per event with a deterministic id (`nudge:{account}:{eventId}:{start}`) that durably sleeps; calendar changes cancel and recreate it.
- **Approvals:** the workflow waits on a DBOS message (`recv`) with a timeout; expiry ends in `expired`, never in send.
- **Batching:** the turn workflow waits up to 2.5 s after the first message for more messages from the same user, then runs one turn.
- **Non-replayable external calls** (a box turn, any call whose side effects we cannot make idempotent): split into a completed `dispatched` step and the call step; on recovery, `dispatched` without `completed` → `interrupted`, never re-called (ADR-0016).
- **Structured run outcomes:** every routine or automation run ends with one typed outcome — `nothing_to_report` (with reason), `result` (summary, urgency `normal` | `time_sensitive`, optional expiry and artifacts) or `blocked` (what the user must do); `result` and `blocked` may carry **`needs_ok` items** — out-of-manifest steps that were drafted or skipped instead of waiting (ADR-0010 §3). The notification gate acts on the outcome, not on free text (pattern from OpenInstinct `shared/schedules/outcome.ts`; its `timing.ts` is a reference for time-zone-safe schedule maths).
- **Box concurrency gate:** a global semaphore (Postgres advisory lock + counter) limits awake boxes to the substrate plan's limit; turns beyond it wait in the queue with user messages first (ADR-0016 §6a).
- **Pre-emption:** a new user message cancels in-flight lower-priority workflows for that user that have not reached an outward step.

## Consequences

- Positive: one store for state and execution; crash-safe; simple local dev (Postgres only).
- Negative: lock-in to DBOS's programming model; partitioned-queue behaviour and cancellation semantics must be verified in a spike.
- Follow-ups: spike (Harshith) to confirm per-key concurrency, workflow cancellation and `recv` timeouts under load; fall back to Temporal Cloud if DBOS fails the spike or above ~1k active users.

## Validation

- Chaos test: kill a worker mid-turn and mid-approval; no duplicate outbound message, no lost reminder. Kill a worker and a box mid box-turn; the turn becomes `interrupted` and is not re-sent to the box.
- Reminder punctuality ≥ 99% within 60 s.

## References

- [DBOS scheduled workflows](https://docs.dbos.dev/typescript/tutorials/scheduled-workflows) · [DBOS queues](https://docs.dbos.dev/typescript/tutorials/queue-tutorial)
- [pg-boss scheduling](https://github.com/timgit/pg-boss/blob/master/docs/api/scheduling.md)
- Lecture: "workflow versus job queue", Stanford CS146S, 2026-10-09
- [oss-landscape.md §2.3](../research/oss-landscape.md)
