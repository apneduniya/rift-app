# Box substrate alternatives (managed and self-hosted)

> Status: Research · 2026-10-12

> **Research input, not a decision.** [ADR-0016 §6a](../adr/0016-agent-box-runtime.md) currently picks Maritime for v1. This page compares it with the alternatives. Where they differ, the ADR decides until it is amended.

**Scope.** Each Rift user needs a "box" with these properties:

- An isolated micro-VM or sandbox that runs the unmodified Claude Code / Codex CLI plus the box agent.
- A ~1 GB persistent workspace that survives sleep.
- Near-zero cost while idle, and a wake time of about 1–2 s.
- An egress allowlist enforced outside the guest.
- An API to provision, wake and exec.
- Preferably a Singapore region.
- A headless-Chromium VM per browser task (ADR-0018).

**Method.** All prices are in USD and come from each vendor's official pricing page or docs, checked on **2026-10-12** (URLs in §8). "Not published" means I looked on 2026-10-12 and the vendor does not state it. Figures I calculated are marked "calc". Nothing here was measured; the spike (ADR-0016 §2a) must confirm wake times.

---

## 1. Answer first

- **Is Maritime's $1.50 per extra machine high?**
  - **For a bundle with unmetered compute, it is normal.** $1.50 buys about 18 box-hours a month on E2B or Daytona (≈ $0.083/h for 1 vCPU / 2 GB). That is about 36 min a day, which is above our base usage.
  - **For a user who is mostly idle, it is high: 3–20× the market rate for keeping a sleeping box.**
    - Sprites cold storage: ≈ $0.02/GB-month.
    - Vercel Drive: $0.05/GB-month.
    - Fly volume plus stopped rootfs: ≈ $0.45/month.
    - Daytona stopped disk under 5 GB: $0.
  - **The extra slot does not add awake capacity.** Starter stays at 5 awake, Growth at 25. At 20–40% of users awake at peak, the awake cap forces the plan upgrade long before machine count does: Starter stops at about 12–25 users and Growth at about 60–125 users.
- **Recommendation (detail in §7):**
  - **v1: Vercel Sandbox in `sin1`.** It is the only option that meets the Singapore, host-side egress firewall and persistent-workspace filters. Total infra fits $60 up to about 15–20 users and is ≈ $74–80 at 30 (Fly ≈ $68). No VM-isolated Singapore option fits $60 at 30 users.
  - **Fallback: Fly.io Machines in `sin`.** They are the cheapest and restore memory in a few hundred ms, but egress must be built by us.
  - **Maritime stays acceptable for a pilot of 10 users or fewer.** It is not a good fit beyond that because of the awake cap, its US hosting, the 30 s `/chat` budget, and slots that stay billed for churned browser VMs.

## 2. Usage assumptions (used in every cost table)

| Assumption | Base | High |
|---|---|---|
| Box time per user per day, including the 10-min warm idle window | 30 min (15 h/month) | 90 min (45 h/month) |
| Browser-VM time per user per month | 1 h | 3 h |
| **Billed awake hours per user per month** | **16 h** | **48 h** |
| Box size while awake | 1 vCPU / 2 GB (Maritime's machine size, so comparisons are like for like) | same |
| CPU actually busy while awake (matters only where billing is by *active* CPU: Vercel, Sprites, Cloudflare, Railway) | 10% (CLI mostly waits on the model; Vercel's own examples assume 10%) | 10% |
| Memory actually used (Sprites and Railway bill actual memory) | 1.5 GB | 1.5 GB |
| Persistent workspace | 1 GB | 1 GB |
| Image / snapshot stored per user where billed | ≈ 2 GB | ≈ 2 GB |
| Awake at peak (concurrency) | 30% of users (range 20–40%) | 40% |
| Data egress | negligible (text turns) | negligible |

The "all users have a box" assumption holds: every user keeps a workspace even if they are not active that day.

## 3. Provider facts

### 3a. Managed substrates

| Provider | Isolation | Persistent workspace and price | Idle billing | Wake (type) | Singapore? | Max session | Concurrency | Egress allowlist | Notable limits |
|---|---|---|---|---|---|---|---|---|---|
| **Maritime** | Firecracker micro-VM (per its docs) | `/data` disk, 5 GB SSD included; +5 GB $2 / $1.50 / $1 | Sleeping machines free; the flat slot fee is still paid | ≈ 1.1–1.4 s, memory snapshot | **No.** Privacy policy says US "and other countries"; hosting sub-processors are Railway, AWS and Hetzner | Exec: 60 s attached, 3,600 s detached | Awake cap 5 / 25 / 60 per plan; over cap returns "retry in 15 s" | Pricing page claims "limit which sites each machine may reach"; Claude Code guide says VMs have "normal outbound network access". **Unverified** | `/chat` must reply in 30 s (our turns run 10–120 s, so use detached exec or background-and-poll). Extra slots "stay bought, and billed, through the end of the cycle even if you delete" (hurts per-task browser VMs). Browser "Computers" need a paid plan and count as machines |
| **E2B** | Firecracker | Pause keeps filesystem and memory, kept indefinitely; storage listed "Free" | Paused billing not stated (storage free per pricing page) | ≈ 1 s resume, memory | Not published (E2B BYOC on AWS/GCP is Enterprise only) | 1 h Hobby / 24 h Pro, reset by pause/resume | 20 Hobby / 100 Pro | Yes: `allowOut` / `denyOut` by IP, CIDR or domain (SNI/Host), enforced outside the guest | Pro is $150/month fixed. Hobby has a one-time $100 credit. No static egress IPs. Infra is Apache-2.0 |
| **Daytona** | Containers by default ("dedicated kernel" claimed); VM sandboxes optional | Stopped = "billed for reserved disk only", $0.000108/GiB-h after the first 5 GiB free; archived = free | Stopped: disk only | Filesystem restart; time not published | **No** (us, eu only) | Not published | Not published | `networkAllowList` only on Tier 3+; Tiers 1–2 have restricted egress that cannot be overridden | $200 free credit. Repo was AGPL-3.0 (not checked today: GitHub shows only a frozen LICENSE at v0.190.0) |
| **Modal Sandboxes** | gVisor (VM sandboxes are alpha, allowlist-only) | Modal Volume $0.09/GiB-month, first 1 TiB free | Nothing while terminated; no memory pause (memory snapshots experimental) | Cold start plus volume mount; filesystem snapshots only | `ap-southeast` narrow region (city not stated), **1.75×** price | Not published | 100 containers (Starter) | Yes: `outbound_domain_allowlist` / `outbound_cidr_allowlist`, `block_network` | Sandbox rates are about 3× Modal's own function rates. $30/month credit on Starter |
| **Fly.io Machines** | Firecracker | Volume $0.15/GB-month; stopped/suspended rootfs $0.15/GB-month | Suspended = storage only | **A few hundred ms** resume from suspend (memory ≤ 2 GB, no swap); ≈ 2 s+ cold | **Yes, `sin`** (≈ 1.27× `iad`: shared-cpu-1x 1 GB $8.50/month) | None | Not published | **None native that I found.** Needs our own egress proxy plus guest firewall | Volumes are pinned to one host. Singapore had a capacity incident on 2026-03-29. Shared CPU can be throttled |
| **Sprites (Fly)** | Hardware-isolated micro-VM (hypervisor not named) | 100 GB filesystem, pay for bytes used: cold $0.02/GB-month, hot $0.50/GB-month while awake | Warm and cold Sprites: no compute charge | Warm "resume quickly", cold "a bit longer"; not quantified | **Cannot pin a region** (placed near caller, per Fly community answer, Jan 2026) | Not published | 100 running / 100 warm per org (Hero) | Yes: DNS-based allowlist set from outside; private IPs always blocked | Bills *actual* CPU ($0.0385/CPU-h) and memory ($0.021875/GB-h). Creation rate 10/min on pay-as-you-go |
| **Cloudflare Containers / Sandbox SDK** | micro-VM per instance | **Disk is ephemeral** ("fresh disk from the container image"); persist to R2 or snapshots | Billing stops when the instance sleeps | 1–3 s cold start | **No control** (nearest location with the image pre-fetched) | Not published | Not published | Yes: the Worker controls outbound (`enableInternet`, outbound interception) | $5 Workers Paid. Smallest useful size is standard-1 (½ vCPU / 4 GiB). Workspace sync on every wake is extra work |
| **Vercel Sandbox** | Firecracker | Persistent sandboxes auto-snapshot on stop: $0.08/GB-month snapshots; Drives (beta) $0.05/GB-month. **Snapshots expire 30 days after last use by default, and the sandbox is then re-created empty.** Set `snapshotExpiration: none` + `keepLastSnapshots: {count: 1}`, or keep `/workspace` on a Drive | Stopped = snapshot/drive storage only | Boot from filesystem snapshot (no memory); time **not published** | **Yes, `sin1`** (regional rates differ from `iad1`; `sin1` figures not readable on 2026-10-12) | 24 h per session on Pro, unbounded overall | 10,000 on Pro | **Yes:** host-side firewall, domain allowlist, live updates, optional credential brokering | Pro $20/month includes $20 usage credit. Active CPU billed only while busy |
| **Northflank** | Managed cloud: microVM (Kata) for CPU sandboxes | Disk $0.15/GB-month | Per-second; services can be paused | Not published | `asia-southeast` region (city not stated on its regions page, 2026-10-12) | Not published | Not published | Not published for sandboxes | 1 vCPU / 2 GB ≈ $0.033/h (calc). Free Developer tier |
| **Blaxel** | Micro-VM ("hardware-isolated") | Volume $0.12/GB-month; standby snapshot $0.20/GB-month | Standby: snapshot storage only | ≈ 25 ms from standby (vendor claim), memory | Not published | Starter tiers have TTLs | 10 free; 50 with a $20 top-up; 200 with $50 | Proxy / firewall / egress-IP features | $0.0000115/GB-RAM-s (CPU included). Up to $200 credit |
| **Runloop** | microVM | Devbox storage $0.00034/GB-h (≈ $0.25/GB-month) continues while suspended | Suspended: storage only | Not published | Not published | Not published | Trial 3 running | Per-devbox egress policies | **Suspend/resume needs Pro at $250/month.** CPU $0.108/h, memory $0.0252/GB-h |
| **Morph Cloud** | VM (hypervisor not stated) | Snapshots: 1 MCU = 5 TB-h of snapshot storage (≈ free at our size) | Snapshot only | Not published | Not published | Not published | Not published | Not published | 1 MCU = 1 vCPU-h or 4 GB-h, $0.05. Team plan $40 includes 1,000 MCU |
| **Together Code Sandbox (ex-CodeSandbox SDK)** | microVM | Shared filesystem $0.16/GiB-month | Hibernation billing not published | Not published | Not published | Not published | Not published | Not published | vCPU $0.0446/h + $0.0149/GiB-h. codesandbox.io/pricing returned 403 |
| **Koyeb** | "Secure VMs on bare metal" (hypervisor not named) | Volumes reportedly only in Washington and Frankfurt (secondary source) | Scale-to-zero: deep sleep 1–5 s, light sleep ≈ 200 ms (docs, via search) | — | Singapore listed for Postgres only | Sandboxes reportedly auto-delete at ≤ 24 h (competitor source) | — | Not published | **Sandbox pricing not published.** Joined Mistral AI on 2026-02-17. Not modelled |
| **Railway** | Containers (not VMs) | Volume $0.15/GB-month | Stopped services cost nothing; usage billed on actual CPU and memory | Container cold start | **Yes:** `asia-southeast1-eqsg3a` (Singapore metal) | — | Replicas: Pro 42 per service | Not published | Pro $20 per workspace includes $20 usage. Container isolation does not meet ADR-0016 §6. Railway also lists Sandbox VMs at $0.00001929 per GB-s and per vCPU-s (active use), ≈ $1.8/user at base usage (calc); their isolation was not checked |
| **Beam** | Non-root containers (gVisor not stated) | Storage included up to 1 TB | Not published | Not published | Not published | Not published | 30 CPU containers (Developer), 1,000 (Team $89) | Not published | Sandbox: $0.0000375/core-s (1 core = 2 vCPU), $0.0000064/GiB-s. beta9 runtime is **AGPL-3.0** |

**Also noted:**

- **Alibaba Cloud FC Agent Sandbox** runs in Singapore and accepts the E2B SDK/CLI (Alibaba release log, July 2026). Pricing was not checked. It is worth a look only if E2B's API is wanted in Singapore.

### 3b. Self-hosted options

| Option | Isolation | Singapore? | Cost (monthly) | Fit |
|---|---|---|---|---|
| **EC2 with nested virtualization + Firecracker** | Firecracker inside a Nitro VM (two layers) | Yes | AWS lists supported **families** (C7i, C7i-flex, M7i, M8i, C8i, R8i, …) without a size floor. Singapore on-demand (ec2.shop): **c7i-flex.large $71** (2 vCPU / 4 GB ≈ 2 boxes), m7i.large $92 (8 GB ≈ 4 boxes), m7i.xlarge $184. Spot m7i.large ≈ $31 | **Finding to verify:** a `.large` host may undercut the "$184 cheapest" figure in ADR-0016 §6a. It still adds $71–92 to a $60 budget, and we own the fleet, images, patching and on-call. AWS recommends bare metal for latency-sensitive nested workloads |
| **OVH bare metal, Singapore** | Firecracker on KVM (native) | Yes | Advance-1 (6c/12t EPYC 4244P, 32 GB) **from $136/month + $136 setup** ("soon available" on some configs) | ≈ 15–18 boxes at 1.5 GB. Cheapest native KVM in Singapore. Single host, no autoscaling |
| **Latitude.sh** | Firecracker on KVM | 25 locations incl. APAC; Singapore for this plan **unconfirmed** | m4.metal.small (64 GB) $189–296/month (two pricing pages disagree) | Similar to OVH, pricier |
| **Hetzner AX** | — | **No.** Hetzner Singapore is cloud only; dedicated root servers are Germany/Finland only | AX42 ≈ €97/month after the 2026-06-15 price change (Falkenstein/Helsinki) | Data leaves the region and adds ≈ 150–200 ms per round trip. Hetzner Cloud VMs have no KVM, so only gVisor is possible. **Drop** |
| **gVisor or Kata on a cheap VPS** | gVisor (systrap) needs no KVM; Kata needs KVM (nested or bare metal) | Any | VPS price only | gVisor is a user-space kernel, not a hardware boundary, and the host kernel stays shared. Kata = micro-VM, so it needs the same hosts as Firecracker. Both Apache-2.0 |
| **Docker + gVisor on our t4g.medium** | gVisor (Graviton has no KVM, so no Firecracker or Kata) | Yes | $0 extra | 4 GB is shared with Postgres and the control plane, so ≈ 1–2 boxes. **A box escape lands on the host that holds Rift's database and secrets.** Breaks ADR-0016 §6 ("Firecracker micro-VM per user") and would need an ADR amendment. **Not recommended** |

Licences: Firecracker, gVisor, Kata Containers and E2B infra are **Apache-2.0** (checked on GitHub 2026-10-12). Beam beta9 is **AGPL-3.0**. Daytona was AGPL-3.0 as of its last release. Under AGENTS.md we may *use* AGPL hosted services but must not copy their code.

## 4. Monthly box cost by provider (base usage: 16 awake h/user/month)

Covers box and browser VMs only. It excludes the control plane (t4g.medium $31 + ≈ $10 misc). Plan fees are included; one-off credits are not (see the note after the table).

| Provider (region modelled) | Fixed | Per user (calc) | **10 users** | **30 users** | **100 users** | **300 users** |
|---|---|---|---|---|---|---|
| Maritime, browser VMs as a small pool | Plan | flat | **$20** (Starter) | **$40** Starter + 13 extra (queues at 6–12 awake vs cap 5) · **$100** Growth (no queue) | **$106** Growth + 5 extra (queues above 25 awake) · $500 Scale | **$500** Scale (queues above 60 awake) |
| Maritime, one browser "Computer" per user | Plan | flat | $20 | $80 (queue) · $100 Growth | $225 (Growth + 100 extra) | $600 (Scale + 100 extra) |
| **Vercel Sandbox** (`iad1` rates; `sin1` rates not readable, uplift unknown) | $20 Pro (includes $20) | ≈ $1.09 | **$20** | **$33** | **$109** | **$327** |
| **Fly.io Machines** (`sin`) + $3 egress-proxy machine | — | ≈ $0.81 | **$11** | **$27** | **$84** | **$246** |
| Sprites (region not pinnable) | — | ≈ $0.68 | $7 | $20 | $68 | $204 |
| Cloudflare Containers (standard-1) | $5 | ≈ $0.68 + R2 sync | $12 | $25 | $73 | $209 |
| Northflank (`asia-southeast`) | — | ≈ $0.68 | $7 | $20 | $68 | $204 |
| Railway (Singapore, containers) | $20 Pro (includes $20) | ≈ $0.53 | $20 | $20 | $53 | $159 |
| Morph Cloud (pay-as-you-go MCU) | — | ≈ $0.82 | $8 | $25 | $82 | $246 |
| Daytona (US/EU) | — | ≈ $1.32 | $13 | $40 | $132 | $396 |
| E2B (US) | $0 Hobby → $150 Pro when > 20 concurrent; Pro+ $650 when > 100 | ≈ $1.32 | $13 | $40 | $282 | $546 (Pro, ≤ 100 awake) – $1,046 (Pro+, 90–120 awake) |
| Together Code Sandbox | — | ≈ $1.35 | $14 | $41 | $135 | $405 |
| Beam | $0 → $89 Team when > 30 concurrent | ≈ $1.82 | $18 | $55 | $182–271 | $635 |
| Blaxel | Tier top-up $20–50 | ≈ $1.84 | $20 | $55 | $184 | $552 |
| Modal (`ap-southeast` 1.75×, less $30 credit) | — | ≈ $3.33 | $3 | $70 | $303 | $969 |
| Runloop (suspend needs Pro) | $250 | ≈ $3.27 | $283 | $348 | $577 | $1,231 |
| Self-host EC2 nested (c7i-flex.large → m7i.xlarge, + EBS) | host | — | $76 | $97 (m7i.large, ≈ 4 concurrent; queues) | $194+ | $390+ |
| Self-host OVH Advance-1 SG | host | — | $136 (+$136 once) | $136 | $136 (≈ 15–18 concurrent; queues at 30 awake) | $272–408 |

**Total infra (boxes + control plane ≈ $41: t4g.medium $31 + ≈ $10 misc), base usage:**

| | 10 users | 30 users |
|---|---|---|
| Maritime | $61 | $81 (queues) / $141 (Growth) |
| Vercel (`iad1` rates) | $61 | $74 |
| Fly `sin` | $52 | $68 |
| Sprites | $48 | $61 |

**How the per-user figures were derived (calc):**

- E2B / Daytona: (1 × $0.0504 + 2 × $0.0162)/h × 16.
- Fly: $0.0224/h × 16, plus $0.30 rootfs and $0.15 volume.
- Vercel: 1.6 active CPU-h × $0.128, plus 32 GB-h × $0.0212, plus $0.16 snapshot and $0.05 drive.
- Sprites: 1.6 CPU-h × $0.0385, plus 24 GB-h × $0.021875, plus storage.
- Modal: 0.5 core × $0.00003942/s, plus 2 GiB × $0.00000667/s, × 57,600 s × 1.75.

**High usage (48 awake h/user/month), 30 / 100 users:**

| Provider | 30 users | 100 users |
|---|---|---|
| Fly `sin` | $49 | $156 |
| Sprites | $56 | $185 |
| Vercel | $86 | $285 |
| E2B / Daytona | $119 | $397–547 |
| Maritime | $100 (Growth) | $106 with queueing, or $500 (Scale) |

Heavy use favours Maritime's flat fee from about 45 h/user/month upwards, but only while the awake cap is not hit.

**Beta runway credits (one-off, not in the tables):**

- Daytona $200
- Blaxel up to $200
- E2B Hobby $100
- Modal $30/month (already netted above)
- Daytona startup programme up to $50k

## 5. Is $1.50 per extra Maritime machine high?

The question is what $1.50 a month buys elsewhere.

| What the $1.50 is compared with | Equivalent elsewhere |
|---|---|
| Awake compute, 1 vCPU / 2 GB | ≈ 18 h on E2B/Daytona · ≈ 67 h on Fly `sin` · ≈ 1.4 user-months on Vercel at our base usage |
| Keeping one idle user's box (1 GB workspace + image) | Sprites ≈ $0.06 · Vercel ≈ $0.21 · Fly ≈ $0.45 · Blaxel ≈ $0.52 · Daytona ≈ $0 (under 5 GB) |
| Break-even vs metered (base user, 16 h) | Cheaper than E2B, Daytona, Modal, Blaxel and Runloop. Dearer than Fly, Sprites, Vercel, Northflank and Cloudflare (≈ $0.7–1.1) |

**Verdict:**

- **Within the market band.** Maritime's $1.00–1.50 per machine is a normal price for a flat, unmetered micro-VM.
- **About 1.5–2× what light users actually cost on metered Firecracker platforms.**
- **The real cost driver is the awake cap.**
- **Deleted slots keep billing** until the end of the cycle.

## 6. Ranking against Rift's filters

Filters: (1) ≤ $60 total infra at 10–30 users, i.e. ≤ ≈ $20–30 for boxes; (2) Singapore region; (3) egress enforced outside the guest; (4) persistent workspace across sleep; (5) Firecracker-class isolation per ADR-0016 §6; (6) wake target 1–2 s.

| Provider | Budget | SG | Egress outside guest | Persistence | Isolation | Wake | Pass? |
|---|---|---|---|---|---|---|---|
| **Vercel Sandbox** | ✓ at 10 ($61 total); ✗ at 30 ($74 total) | ✓ | ✓ | ✓ | ✓ | ? (filesystem boot; measure) | **Yes, if wake time is met** |
| **Fly Machines** | ✓ at 10 ($52); ✗ at 30 ($68) | ✓ | ✗ (build proxy) | ✓ | ✓ | ✓ (memory suspend) | Partial |
| Maritime | ✓ at 10 users; ✗ at 30 without queueing | ✗ (US) | ? | ✓ | ✓ | ✓ | Partial |
| Sprites | ✓ | ✗ (not pinnable) | ✓ | ✓ | ✓ | ? | Partial |
| Cloudflare | ✓ | ✗ | ✓ | ✗ (ephemeral disk) | ✓ | ✓ | No |
| E2B / Daytona / Blaxel / Morph / Together | ✓ / ✗ | ✗ | mixed | ✓ | mixed | mixed | No (region) |
| Northflank | ✓ | ? (city unstated) | ? | ✓ | ✓ | ? | Revisit if `asia-southeast` = SG |
| Modal, Runloop, Beam | ✗ | — | — | — | — | — | No (cost) |
| Railway | ✓ | ✓ | ✗ | ✓ | ✗ (containers) | — | No (isolation) |
| Self-host EC2 / OVH | ✗ (+$71–136) | ✓ | ✓ | ✓ | ✓ | ✓ | Later (ADR-0016 §7) |
| t4g.medium + gVisor | ✓ | ✓ | ✓ | ✓ | ✗ (co-located with DB) | ✓ | No |

## 7. Recommendation

**v1: Vercel Sandbox in `sin1`, behind the existing box-manager interface.**

- **Why:**
  - It is the only managed option that is Firecracker-isolated, runs in Singapore, and has a host-side egress allowlist (the guest cannot change it).
  - It provides a persistent workspace (persistent sandbox plus a Drive for `/workspace`).
  - It has no awake cap (10,000 concurrent) and a 24 h session limit.
  - Box cost: ≈ $20 at 10 users, $33 at 30, $109 at 100 (`iad1` rates). The `sin1` uplift is unknown; Fly's Singapore uplift is 1.27×, which is only an assumption for Vercel. Total infra fits $60 to about 15–20 users and is ≈ $74–80 at 30. At 30 users every VM-isolated Singapore option is over $60, as `cost-model.md` already shows ($75).
  - Its credential-brokering firewall could later keep even the toolhost turn token out of the guest.
- **Conditions to clear in the spike:**
  - Measure resume-from-snapshot time to first CLI token. A filesystem-only restore reboots the VM and restarts Node, so the 1–2 s target is not guaranteed.
  - Read the `sin1` rates in the dashboard.
  - Turn off snapshot expiry (`snapshotExpiration: none`, `keepLastSnapshots: {count: 1}`). The 30-day default would silently wipe a quiet user's workspace and sign-in.
  - Confirm Drive (beta) durability, or keep the workspace on the snapshot alone.
  - Confirm Vercel's DPA and its sub-processor entry (Q25).
- **Browser VMs:** use a non-persistent sandbox per task, deleted afterwards. That costs only the minutes used, with no slot churn.

**Fallback: Fly.io Machines in `sin`, one Machine plus one 1 GB volume per user, suspended when idle.**

- **Strengths:**
  - Cheapest Singapore Firecracker: ≈ $11 at 10 users, $27 at 30, $84 at 100.
  - Memory-restore wake in a few hundred ms.
  - No awake cap.
- **Cost of choosing it:**
  - We must build egress control: a small egress-proxy app on Fly's private network, with each box's default route and DNS forced through it by the box agent (root) while the CLI runs unprivileged. That is weaker than host-side enforcement and needs a pen-test item.
  - Volumes are pinned to one host.

**Keep Maritime only for a pilot of 10 users or fewer.**

- At that size it is $20 and needs no egress build.
- Above that, three things make it more expensive or harder to operate than the two options above:
  - the awake cap
  - US hosting (Railway/AWS/Hetzner)
  - the 30 s `/chat` budget
- Slot churn also rules out the ADR's "browser VMs created per task and deleted" plan on Maritime. Use a fixed pool, or Maritime's per-user Computers (which doubles the machine count).

**Self-host (ADR-0016 §7)** stays the later target.

- Today's cheapest Singapore entry points are a c7i-flex.large/m7i.large nested host (**$71–92**, to verify against the ADR's $184 figure) or OVH Advance-1 (**$136**).
- Neither fits $60 alongside the control plane.

If adopted, this changes ADR-0016 §6a and the cost-model v1 line. That needs an ADR amendment and Harshith's sign-off, which this page does not make.

## 8. Sources (all checked 2026-10-12)

**Maritime**
- Pricing: https://maritime.sh/pricing
- How it works: https://maritime.sh/docs/how-it-works
- Full docs (limits, billing, Computers): https://maritime.sh/llms-full.txt
- Privacy (hosting, sub-processors): https://maritime.sh/privacy

**E2B**
- Pricing: https://e2b.dev/pricing
- Persistence: https://docs.e2b.dev/sandbox/persistence
- Internet access: https://docs.e2b.dev/network/internet-access
- BYOC: https://changelog.e2b.dev/docs/byoc

**Daytona**
- Pricing: https://www.daytona.io/pricing
- Billing: https://www.daytona.io/docs/en/billing
- Sandboxes: https://www.daytona.io/docs/en/sandboxes
- Network limits: https://www.daytona.io/docs/en/network-limits

**Modal**
- Pricing: https://modal.com/pricing
- Region selection: https://modal.com/docs/guide/region-selection
- Sandbox networking: https://modal.com/docs/guide/sandbox-networking

**Fly.io**
- Pricing: https://docs.fly.io/about/pricing
- Suspend/resume: https://docs.fly.io/reference/suspend-resume.md
- Sprites pricing: https://fly.io/sprites
- Sprites docs: https://docs.fly.io/sprites
- Sprites networking: https://docs.fly.io/sprites/concepts/networking.md
- Sprites region placement: https://community.fly.io/t/where-do-sprites-dev-sprites-live-as-in-which-fly-io-region-is-it/26775

**Cloudflare**
- Containers pricing: https://developers.cloudflare.com/containers/pricing/
- Containers architecture: https://developers.cloudflare.com/containers/platform-details/architecture/
- Sandbox SDK: https://developers.cloudflare.com/sandbox/

**Vercel**
- Sandbox pricing: https://vercel.com/docs/sandbox/pricing
- Regions: https://vercel.com/docs/sandbox/concepts/regions
- Persistent sandboxes: https://vercel.com/docs/sandbox/concepts/persistent-sandboxes
- Firewall: https://vercel.com/docs/sandbox/concepts/firewall

**Other managed providers**
- Northflank: https://northflank.com/pricing · https://northflank.com/docs/v1/application/sandboxes/sandboxes-on-northflank-cloud
- Blaxel: https://blaxel.ai/pricing · https://docs.blaxel.ai/Sandboxes/Overview
- Runloop: https://www.runloop.ai/pricing
- Morph: https://cloud.morph.so/web/pricing
- Together Code Sandbox: https://www.together.ai/pricing · https://docs.together.ai/docs/together-code-sandbox
- Koyeb: https://www.koyeb.com/pricing · https://www.koyeb.com/docs/run-and-scale/scale-to-zero
- Railway: https://railway.com/pricing · https://docs.railway.com/reference/regions
- Beam: https://www.beam.cloud/pricing
- Alibaba FC Agent Sandbox: https://help.aliyun.com/en/functioncompute/feature-release-log-for-fc-agent-sandbox-2026

**Self-hosting**
- AWS nested virtualization: https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/amazon-ec2-nested-virtualization.html
- EC2 Singapore prices: https://ec2.shop (region `ap-southeast-1`)
- OVH Singapore: https://www.ovhcloud.com/en/bare-metal/dedicated-server-singapore/
- Latitude.sh: https://latitude.sh/pricing
- Hetzner locations: https://docs.hetzner.com/cloud/general/locations/
- Hetzner price adjustment: https://docs.hetzner.com/general/infrastructure-and-availability/price-adjustment/
- gVisor platforms: https://gvisor.dev/docs/user_guide/platforms/

**Licences (GitHub)**
- https://github.com/firecracker-microvm/firecracker
- https://github.com/google/gvisor
- https://github.com/kata-containers/kata-containers
- https://github.com/e2b-dev/infra
- https://github.com/beam-cloud/beta9
- https://github.com/daytonaio/daytona
