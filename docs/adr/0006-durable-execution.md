# ADR-0006: Use DBOS Transact on Postgres for workflows, queues and per-user schedules

- **Status:** Accepted (Adarsh, 2026-10-11)
- **Date:** 2026-10-11
- **Deciders:** Adarsh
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
- Follow-ups: spike (Adarsh) to confirm per-key concurrency, workflow cancellation and `recv` timeouts under load; fall back to Temporal Cloud if DBOS fails the spike or above ~1k active users.

## Validation

- Chaos test: kill a worker mid-turn and mid-approval; no duplicate outbound message, no lost reminder. Kill a worker and a box mid box-turn; the turn becomes `interrupted` and is not re-sent to the box.
- Reminder punctuality ≥ 99% within 60 s.

## As built: the daily summary (feat/approvals-summary, 2026-10-18)

- **One `daily-summary` routine per person** with their own chat (MVP scope Part 1 "Sends one summary at 6pm", Flow A step 9). It is a normal routine (template in `packages/templates`, `managed: true`), so it runs in the household box on the person's own plan or the family's shared one (ADR-0005), through the usual gate, and only reaches their own chat.
- **Settings are the source of truth**, on `household_members`: `daily_summary` (on by default), `summary_at` (local "HH:mm", 18:00), `summary_level` (`full` / `less`), `quiet_start` / `quiet_end`, `email_backup` (stored only). The portal (Settings, Automations, the sign-up toggle) and the gateway change only these columns. A worker schedule (`summary-sync`, every minute) asks `app_private.daily_summaries_to_sync` who is out of step (no routine, on/off, time, or time zone changed) and reconciles each in their own RLS (`apps/worker/src/summaries.ts`). Next run is computed on the person's wall clock (`firstOccurrence`, DST-safe).
- **Skipped when there's nothing worth saying** (`quietIfEmpty`; a `blocked` outcome is also silent for the managed summary, gate decision `suppressed_blocked`, so a child without mail or calendar never gets a nightly "couldn't do it"), and **never run or sent in quiet hours** (checked in the routine's `prepare`, for every routine; the routine moves on to its next time). A summary turned off a moment ago is skipped even before the sync pauses it.
- **Style:** every routine prompt now carries the person's chosen style line (the chat's `STYLE_LINES`).
- **"less" / "stop summaries"** are deterministic gateway replies, no model and no box (`apps/gateway/src/summary-reply.ts`, next to the "page" shortcut): "stop summaries" (and close variants) turns the summary off; a bare "less" counts only within 3 days after a summary was delivered, sets `summary_level = less` (only what needs them, at most 6 lines, silent on quiet days). Otherwise the words go to the agent as usual. *Decision to confirm:* what "less" means.
- The agent's routine tools don't offer or change the managed summary; they point the person to Settings or the replies above.

## As built: a turn that ends without a reply (fix/silent-turn, 2026-10-18)

Found in the live Boat walkthrough: when the toolhost refused every `send_to_user`, or the agent CLI rejected it, the turn still ended `success` and the person got silence.

- **Who is waiting.** A chat turn (`conversationTurn`) whose messages include anything other than a reaction: a DM, or a mention in a group. A turn of only reactions waits for nothing (the prompt tells the agent to call no tool). Routines, profile scans, school mail runs and browser tasks call `callBox` without `finishTurn`, so they never get this fallback and a routine with nothing to say stays quiet. Shortcut replies (`page`, summary replies, a pasted secret) are answered in the gateway and never become turns.
- **What counts as a reply.** In `finishTurn`, after a `success` outcome: an outbox row in the conversation that the turn queued (`<turn>:…`, the key `send_to_user` and `react_to_message` use) or an approval card it raised or showed again (`approval:<id>` for a request with this `turn_id`, or `approval:<id>:<turn>`). A row the gateway already marked `failed` or `blocked` doesn't count, and neither do the worker's own `:note` and `:no_reply` rows. The box client now records, by name only, the tools whose result was an error (`outcome.failedTools`).
- **What happens.** The turn ends `no_reply` (new `turn_status` value, migration 0081). `outcome.noReply` records why: `reason` (`reply_failed`: a reply tool was called but nothing was queued; `no_reply_tool`: none was called) the counts `replyCalls` and `replyErrors`, and `nudged` (below). A fixed line, written in code (`noReplyText`), is queued under `<turn>:no_reply`: for `reply_failed`, "Sorry, I had an answer for you but it couldn't be sent. Please send your message again."; for `no_reply_tool`, "Sorry, <ChatGPT|Claude> stopped without giving me an answer for you, even after I asked it again. Please send your message again." ("even after I asked it again" only when the nudge ran; `noReply.nudged`) It names the plan, a fact the worker knows, so the person knows what failed (OT-054: the old "Sorry, I couldn't finish that" left a family unsure whether Otie itself was broken). That key is unique, so it goes out at most once per turn, and it goes through the outbox, so the gateway's reply-first and group gates and the daily cap apply. In a group it quotes the mention. It never carries model or tool text. An audit event `turn.no_reply` (actor `system`, data: turn id, reason and counts, never content) is written in the same transaction, and only when the fallback was newly queued.
- **Asked once more first (the reply nudge, OT-054, 2026-11-07).** A ChatGPT plan twice ended a turn after a memory search without calling any tool to answer. So before `finishTurn`, inside the same `callBox` step and on the same box and sign-in, a `success` turn whose person is still waiting and got nothing is run once more in the session it just used (`resumeId` = its session id), with a fixed prompt (`NUDGE_PROMPT`: answer their last message now with `send_to_user`; say so plainly if you couldn't find it; repeat nothing). Only `send_to_user` and `react_to_message` are open, so nothing the first run did is done again. It gets a fresh box-agent turn id (the agent refuses one it is still finishing) and a fresh turn token with the same turn id, so its reply counts for the turn; the token's taint is the turn's so far, a tool's included. The first run's outcome stands, with the second's tool calls, failed tools and session id added and `outcome.nudge` (`status`, `errorCode`, `totalMs`); a nudge that fails, or whose stream breaks (`box_stream`; anything else that throws is `nudge_threw`), changes nothing, and `finishTurn` then sends the fallback. A nudge that finds the plan signed out (`auth_required`) makes the turn a sign-out, so the person gets the reconnect note and the plan is marked signed out. Never more than one nudge per turn. A crash during it reruns nothing: the step's replay finds the turn `running` and reports `recovered`.
- **Error notes say what failed (OT-054).** `noteFor` names the part that failed: the box didn't start (`box_*`, `http_5xx`: "I couldn't start up in time… a problem on my side, not yours"), the time limit (`turn_timeout`), or the plan's CLI (`process_exited`, `protocol_error`, `spawn_failed`, `crash_loop`, `no_result`: "<plan> ran into a problem"). Anything else keeps "Sorry, something went wrong on my side."
- **Only after `success`.** Error and interrupted turns already get their own note (`noteFor`), so a turn gets at most one of the two. A closed family never reaches `success`: `box_for_turn` returns no box for it, so the turn fails with `no_plan` (migration 0068).
- **Every opened turn is closed (OT-053, 2026-11-11).** `runBoxTurn` never throws once it has a response: a stream that breaks mid-turn (a box stopped by the idle sweep, "other side closed") or a line that isn't JSON ends the turn as `error` / `box_stream`, keeping the session id and tool calls seen so far. A result that already arrived stands. So every caller of `callBox` closes its turn: a chat turn gets the "I was cut off" note. A routine run closes its turn in `deliver`, in the same transaction as the gate, with the box's outcome (`turnStatusOf`). A sign-out goes through `signedOutInBackground`, as for mail alerts and school mail: the plan is marked and the person is told once (a bare mark would use up that one notice and leave every background run paused in silence; review bot on #88). Then `recordPlanLimit` marks a usage limit on the person's own plan, as `finishTurn` does for chat. A routine run whose box failed records `routine_runs.outcome = failed`, not `interrupted`. Only a run the box reports interrupted is recorded `interrupted`.

## References

- [DBOS scheduled workflows](https://docs.dbos.dev/typescript/tutorials/scheduled-workflows) · [DBOS queues](https://docs.dbos.dev/typescript/tutorials/queue-tutorial)
- [pg-boss scheduling](https://github.com/timgit/pg-boss/blob/master/docs/api/scheduling.md)
- Lecture: "workflow versus job queue", Stanford CS146S, 2026-10-09
- [oss-landscape.md §2.3](../research/oss-landscape.md)

## As built: batching (perf, 2026-10-12; fix/ot-003, 2026-11-03)

The 2.5 s wait above was dropped for speed (`b3f13db`): a plain message starts its turn at once. A message that arrives while a turn is queued, waiting or running joins it (the DBOS deduplication ID `turn:<conversation>` holds until the workflow ends), and the turn's next loop picks up what came in during its run.

A forward is different: people forward a school message and then type "can you sort this out?". Answered at once, the forward got its own reply ("Want me to add the PTM? 1 Yes 2 No"), and the note was then read as the answer to it (OT-003). So a forward's turn waits `TURN_FORWARD_WAIT_SECONDS` (default 3; 0 turns it off; DBOS releases delayed workflows about once a second) and the note joins it. Plain messages are never delayed. Attachments already wait for their media step, so a forwarded photo or voice note needs nothing extra. Not covered: a forward that lands while a turn for the chat is already queued or running joins that turn (the deduplication ID is held), so its wait never applies, and a note sent right after it can still be a turn of its own. That is rarer (the person has to forward mid-reply) and left for now; the fix would be for a running turn to hold its reply briefly when the last thing it picked up is a forward.
