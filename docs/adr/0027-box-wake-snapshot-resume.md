# ADR-0027: Faster box wake-ups: stay on Boat, take back a stopping box, warm windows within the budget; memory snapshots compared but not adopted

- **Status:** Proposed (2026-10-18). The Boat-side changes are built on `feat/fast-wake`. **No vendor switch.**
- **Date:** 2026-10-18
- **Deciders:** Adarsh (approved faster wake-ups within a total of about $60–70 a month for 50–100 users)
- **Notion record:** to be logged
- **Related:** ADR-0016 (agent box runtime: §6a Boat, §8 as built, adaptive warm window), ADR-0018 (browser VMs), ADR-0026 (users per member), [cost-model.md](../engineering/cost-model.md), [box-manager.md](../engineering/box-manager.md)

## Context

- A message to a family whose box is stopped waits for a cold start.
  - Measured on Boat, through the box manager, before this change: **median 10.0 s, range 9.8–25.0 s** to the agent's `/health` through the route (5 cycles, `small`, 2026-10-18).
  - About 2.5 s of that is Boat's resume reaching `ready`. About 0.5 s is the route lookup.
  - Most of the rest (~6–7 s) is the guest booting. Boat restores `/usr`, `/etc`, `/opt`, `/var` before systemd starts our services, "a few seconds after `ready`" ([readiness](https://docs.boat.dev/readiness.md)).
- The old fixed 10-minute warm window costs awake time whatever the family's habits.
- The whole stack must stay near $60–70 a month (cost-model.md). Boat's $20 plan returns its price as sandbox time, so box compute is free up to $20 and costs extra above it. The plan's 200 starts a day, not dollars, is what binds at 100 users.
- The option of resuming from a memory snapshot (no boot) is what other substrates sell, so it needs a look.

## Options compared (read 2026-10-18)

| | Resume restores | Resume latency (documented) | ~2 vCPU / 4 GB per hour | Idle cost | Licence | Fit with `BoxProvider` |
|---|---|---|---|---|---|---|
| **Boat** (current) | Disk only; "There is no pause" ([stop](https://docs.boat.dev/snapshots/stop.md)) | "Ready in a few seconds, whatever the size of the disk". Measured: resume → `ready` 1.8–3.7 s, → agent 7–25 s. **A resume while the box is still stopping "takes back the same machine, with no restore": measured 1.3–6.3 s (median 1.8 s)** | `small` **$0.018** | $0 stopped (disk kept 14 days) | Proprietary service | In use (`start` = resume) |
| **E2B** | Memory and disk (`pause()`) | "Approximately 1 second"; pause ≈ 4 s per GiB of RAM ([persistence](https://docs.e2b.dev/sandbox/persistence.md)) | ≈ **$0.166** (per-second vCPU + GiB) | $0 paused, kept indefinitely | Apache-2.0 (SDK and infra) | Good: `stop` = pause, `start` = resume. Hobby: 20 concurrent, 1 h maximum runtime. Pro: $150/month. No Singapore region found |
| **Fly.io Machines** | Memory (Firecracker snapshot, `suspend`) | "A few hundred ms" vs cold start "~2+ seconds" ([suspend-resume](https://docs.fly.io/reference/suspend-resume)) | `performance-2x` 4 GB $66/month in iad; `sin` price **not verified** | Rootfs storage only ($0.15 per GB-month) | flyctl not checked | Good, and the ADR-0016 named fallback (Singapore). But **suspend needs ≤ 2 GB of memory**, snapshots "aren't guaranteed to persist", and a deploy discards them. Our `small` class is 4 GB |
| **Daytona** | VM sandboxes: memory (pause). Containers: disk | Resume latency not published | ≈ **$0.166** | Reserved disk only | The open repo is **AGPL-3.0 and archived** (development moved private) | Possible as a hosted API; never copy its code (AGENTS.md) |

## Decision

1. **Stay on Boat.** Do not switch vendors for wake latency.
   - At our usage the box line is the $20 plan floor. E2B or Daytona at ~9× the hourly price would add $20–60 a month for 1–2 s resumes, which the budget cannot carry.
   - Fly's memory snapshots don't fit a 4 GB box.
   - Revisit if Boat ships pause or memory restore, or if the budget changes.
2. **Use Boat's faster path through the existing interface (built):**
   - Resume **without a type** when the size class is unchanged. Before, every start passed `type`, so the provider first waited for `archived`. Now a message that arrives while the box is still stopping (Boat's stop takes 5–30 s) takes back the same machine: 1.3–1.8 s, against ~10 s for a full resume.
   - If Boat turns that resume away with a 409, the provider waits for `archived` and resumes once more.
   - Not awaited any more: the per-turn `keepAlive` PATCH (0.6–1.4 s from Singapore, every warm turn too).
   - Health polls are flat at ≤ 500 ms (they were backing off to 2 s). State polls run every 500 ms (`BOAT_POLL_MS`, ≥ 250, because a 429 was seen near 2 requests a second).
   - Measured after, full resume: **median 9.4 s (7.2–12.6 s)**, against 10.0 s (9.8–25.0 s) before.
3. **Wake on the first message (built).** The gateway starts the sender's box as the message arrives, before it stores, gates or enqueues it. The cold start then overlaps with the gateway's own work, the DBOS queue pickup and the worker's prompt assembly. That is under a second of our own work when the queue is idle, and the whole queue wait when it is not. Only known users with a usable plan, not still setting up, and messages that will reach a box. One wake per sender per 30 s. `BOX_WAKE_ON_MESSAGE=0` turns it off.
4. **Adaptive warm window with a fleet cost cap (built, ADR-0016 §8).**
   - The window is 10 minutes in the household's own active hours or during a conversation, 2 minutes in its other daytime hours, and 1 minute at night.
   - The fleet's month-to-date box spend is metered from the start log. Running ahead of `BOX_MONTHLY_BUDGET_USD` ($20) shortens windows; going over it gives everyone the night window.
   - Near the daily start limit, windows lengthen instead.
   - Prices and limits come from the provider (`BoxProvider.pricing`), never the manager.
5. **Not done, follow-ups:**
   - **Boat's hydration playbook** (`~/.ascii/playbook.json`: files opened first are fetched first on the next start) and a `.boatignore` belong in the template. Templates are owned by the v3 work and were not touched here. Bake the playbook into `otie-box-v3` and measure: the ~6 s guest boot is now the largest part of a cold start.
   - **Pinning `machineProvider: baremetal`** (by asking Boat support) may remove the slow outliers (one resume took 25 s). Not verified.
   - **Count browser-VM starts** (ADR-0025 school-portal reads, a second provider instance) in the start-limit rule. Until then, set `BOAT_STARTS_PER_DAY` to the plan's limit minus the expected daily reads. Batch each family's reads into one VM per sweep.
6. **Billing:**
   - Boat bills **per second with no minimum per start**: the pricing page, the spike's usage readings, and the account counter (cost-model.md). Short-lived VMs (wakes, portal reads) cost what they run.
   - **The plan's daily start limit binds before dollars do.** Plan for a second Boat seat ($20 more, 200 more starts a day) before about 60 users.
7. **Alerting (recommended, not built; cost-model.md "Alerting"):** $0 on Sentry Developer, Better Stack free heartbeats and AWS Budgets. Alert on:
   - box deletes failing more than 24 times;
   - worker workflow failures, and outbox messages stuck or blocked;
   - WhatsApp disconnects;
   - box spend past 80% of the monthly budget, starts past 80% of the plan, and Boat `429`/`402`;
   - `over_budget` stops, and boxes in `error`;
   - backup age;
   - portal reads ending `redaction_blocked` or `layout_changed`;
   - disk and OOM.

## Consequences

- A typical cold start stays at ~9 s. A reply soon after an idle stop is ~1.5–2 s, and a box kept warm in the family's active hours answers with no wake at all.
- Night and rarely-used hours cost almost nothing; active hours cost the most. At 50 users box compute is ≈ $16.5–17.5 a month, inside the $20 plan (cost-model.md).
- One $20 seat's 200 starts a day does not cover 100 users at the modelled usage, whatever the window (box wakes plus school-portal reads: 354–393 a day). It is tight at 50 (177–196). That needs a seat decision (a second seat brings the total to ≈ $92), not a vendor change.
- A wake on a message that ends up needing no box (for example a link code from a known user) costs one start. The cheap filters keep this rare.
- If memory snapshots become necessary, E2B (Apache-2.0, ~1 s) is the first candidate behind the same interface. It is one more provider package (ADR-0016 §8), at roughly 9× Boat's hourly price.

## References

- Boat: [stop](https://docs.boat.dev/snapshots/stop.md), [readiness](https://docs.boat.dev/readiness.md), [pricing](https://docs.boat.dev/pricing.md), [limits](https://docs.boat.dev/limits.md), [auto-stop](https://docs.boat.dev/long-running-tasks/auto-stop.md), [fail-fast](https://docs.boat.dev/machines/fail-fast.md), [virtualization](https://docs.boat.dev/machines/virtualization.md)
- E2B: [persistence](https://docs.e2b.dev/sandbox/persistence.md), [pricing](https://e2b.dev/pricing), [billing](https://docs.e2b.dev/billing.md)
- Fly.io: [suspend and resume](https://docs.fly.io/reference/suspend-resume), [pricing](https://docs.fly.io/about/pricing)
- Daytona: [pricing](https://www.daytona.io/pricing), [sandboxes](https://www.daytona.io/docs/en/sandboxes.md), [billing](https://www.daytona.io/docs/en/billing.md)
- Measurements: [box-manager.md](../engineering/box-manager.md#wake-latency-2026-10-18-fast-wake)
