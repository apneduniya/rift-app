# boat.dev as Rift's v1 box substrate

> Status: Research · 2026-10-12

> **Research input, not a decision.** [ADR-0016 §6a](../adr/0016-agent-box-runtime.md) currently picks Maritime for v1, and [box-substrate-alternatives.md](box-substrate-alternatives.md) recommends Vercel Sandbox `sin1`, with Fly.io `sin` as the fallback. This page assesses boat.dev against the same filters and cost model because the team has boat credits. Where they differ, the ADR decides until it is amended.

**Method.** All facts come from boat's site, docs, public API spec and GitHub org, plus third-party pages, all read on **2026-10-12** (URLs in §12). Prices are in USD.

- "Not found" means I looked on 2026-10-12 and boat does not state it.
- Figures I calculated are marked "calc".
- Nothing here was measured. The spike in §10 must measure wake times.
- Vendor benchmarks and competitor posts are labelled as such.

---

## 1. Answer first

**Strengths**

- **Cheapest metered option we have looked at.** A `small` VM (2 vCPU / 4 GB) costs $0.018/h, and stopped sandboxes, snapshots and egress are free.
- **What drives cost.** At Rift's base usage the boxes themselves cost about $0.29 per user per month (calc). What we actually pay is set by the **$20/month plan minimum** and the **machine-start limits**:
  - $20 at 10 users
  - $20 at 30 users
  - ≈ $29–100 at 100 users
  - $100–500 at 300 users
- **Good fit for a per-user box.** Each sandbox is a full KVM VM with root and its own kernel. Its persistent disk is snapshotted every minute and on stop. Claude Code, Codex and Chrome are preinstalled. There is a TypeScript SDK, exec with NDJSON streaming, and webhooks.

**Blocking gaps against ADR-0016 as written**

1. **No Singapore and no APAC.** Sandboxes run **only in the EU** (Germany, Finland, France). The only roadmap signal is a line on the YC page: "more regions are coming".
2. **No host-side egress allowlist.** Every sandbox has a public IP and full outbound internet. Egress control would have to be iptables inside the guest, which the guest's root can undo.
3. **Not Firecracker, and the hypervisor is not named.** Boat says each sandbox is a "full VM, own kernel" on KVM. When capacity runs out, sandboxes fall back to Hetzner cloud VMs.
4. **Wake is a filesystem restore plus a reboot.** Memory is not restored, and boat gives no number beyond "a few seconds". The ADR's ≈1.5 s wake target is unlikely to be met. The < 6 s p50 first-reply target needs measuring.
5. **Immature vendor, no assurances yet.**
   - Three people in Paris, YC F26, renamed from "Box" on 2026-09-15.
   - SOC 2 is "in progress". A DPA is available only by email.
   - No SLA; liability is capped at $100 or three months' fees.
   - Retention is inconsistent: the docs keep snapshots "for the life of the sandbox", but the Terms say "up to approximately 30 days".

**Where this leaves boat**

- **Against the §6 filters** of the alternatives doc, boat ranks **Partial**: the same tier as Fly.io, but without Fly's Singapore region and memory-restore wake.
- **Good uses that need no amendment:**
  - spending the credits on the **M0 driver spike**
  - dev and staging boxes
  - per-task browser VMs in non-production testing
- **Production use for real users** would need an ADR-0016 amendment that accepts all of the following, plus founders' sign-off:
  - EU hosting (a sub-processor outside Singapore, Q25)
  - egress enforced inside the guest
  - a KVM VM in place of Firecracker
  - a vendor with no SOC 2

## 2. What boat is

| Item | Fact | Source |
|---|---|---|
| Product | "Persistent Linux VM sandboxes for AI agents": Ubuntu 24.04 VMs with SSH/SCP, Docker inside, a dedicated IPv4 or IPv6, a 60 fps desktop with Chrome, disk snapshots, fork and templates. CLI, HTTP API, Python and TypeScript SDKs | boat.dev/llms.txt, docs `machines` |
| Brand / legal entity | "boat by ASCII" (ascii.dev). Contracting entity: **Dedale AI, Corp.**, a Delaware corporation (1111B S Governors Ave, Dover) | boat.dev/privacy, /terms |
| History | Was "Ascii Box". Renamed **Boat on 2026-09-15**. Legacy `box` endpoints show a Sunset header dated 2026-10-31, but no shutdown has been decided. The GitHub org `ariana-dot-dev` and the docs host (`ariana-…` on Mintlify) show it grew out of Ariana, an earlier product (debugger/IDE) of the same founder | docs `migrating-from-box`, GitHub |
| Founders / team | Anicet Nougaret (CEO) and "Kirill" (CTO; the surname Makarov comes only from a search snippet of ascii.dev, unverified). Team size **3**, Paris. Founded 2024 | ycombinator.com/companies/boat |
| Backers | **Y Combinator, Fall 2026 batch** (YC page; "Backed by Y Combinator" on the homepage). A search snippet of ascii.dev/company mentions Founders, Inc., but that page returned 404 when fetched, so this is **unverified**. Funding amounts: **not found** | YC page, homepage |
| Maturity signals | `@boatdev/sdk` (npm, MIT) first published 2026-09-16, now v1.9.4. Docs updated 2026-10-10. Status page (status.ascii.dev) shows **no component data**. No public changelog was found (`/changelog` returns 404); the Box→Boat migration page is the nearest thing | npm, docs sitemap, status page |
| Hardware | "Standard" hosts: dedicated AMD Ryzen 9 9950X ("baremetal" internally), with each sandbox still a VM. "Fallback" hosts: **older Hetzner cloud VMs**, used instead of a queue when standard capacity is exhausted. They have no `/dev/kvm` and are ≈ 3× slower on boat's build benchmark, at the same price | docs `machines/virtualization`, `pricing` |
| Infra sub-processors | OVH and Hetzner (compute), Cloudflare (edge, plus object storage for snapshots), Stripe, Resend, GitHub, Google | boat.dev/privacy PP-5, /terms |

**Reviews and third-party coverage.** There are no independent reviews with measurements.

- **Freestyle** (a competitor, blog post dated 2026-10-04) says boat is "the best option today" for cost-sensitive users. It criticises three things:
  - secrets live inside the VM, where the agent can read them
  - fallback to Hetzner cloud VMs
  - filesystem-only snapshots
- **sandbox.watch** (verified 2026-10-01) lists the hypervisor, regions, egress controls and compliance as "not stated".
- **hellostack.io** repeats the marketing copy.
- The X account (@boatdotdev, "YC F26") returned HTTP 402 to the fetcher, so **no X posts were reviewed**.
- **Benchmarks.** Boat's own benchmark ([hpc-sandbox-benchmarks](https://github.com/AnicetNgrt/hpc-sandbox-benchmarks)) lives in the CEO's GitHub repo and was run by boat, so treat it as a vendor claim.

## 3. Provider facts (same columns as box-substrate-alternatives §3a)

| Provider | Isolation | Persistent workspace and price | Idle billing | Wake (type) | Singapore? | Max session | Concurrency | Egress allowlist | Notable limits |
|---|---|---|---|---|---|---|---|---|---|
| **boat** | "Full VM, own kernel", "boots its own Ubuntu kernel on KVM". **Hypervisor/VMM and any jailer equivalent not named.** Fallback hosts are Hetzner cloud VMs (layout not documented) | Whole-disk snapshot every minute and on stop, **free, no count limit**. Docs: kept "for the life of the sandbox", "resume… months later". **Terms: "generally retained… up to approximately 30 days"** (conflict). Named snapshots: 10 free, then $1.70/month each | Stopped = **$0** (compute, snapshot, IP) | Placement on a ready machine "usually < 1 s". Resume/fork ready in "**a few seconds**", files hydrate lazily afterwards. **Filesystem only; memory and processes do not survive** (a restore "is like a reboot"). No numeric p50 published | **No.** "In the EU: Germany, Finland and France" | No session cap. Auto-stop TTL defaults to 1 h, counted from create/resume (**not idle time**); 30-day maximum, or `null` for none | Plan cap: 100 / 300 / 1,000 / 2,000. **Starts** (create, fork and resume each count): 12/min, 60/h, 200/day on $20 | **None as a platform feature.** Root inside the guest can add iptables rules (boat documents how to avoid blocking its own agent on TCP 8911 and its WireGuard tunnel) | Smallest size is 2 vCPU / 4 GB. Sync exec ≤ 600 s; detached exec has no limit (attach stream reconnects every 10 min). Exec commands and output kept 90 days and other process output 72 h, unless monitoring is off. Trial: 25 h, 2 at once, TTL ≤ 2 h |

### 3a. Detail by topic

**Isolation**

- Boat's blog says: "Each sandbox boots its own Ubuntu kernel on KVM… all it can reach is that VM's virtual devices."
- The comparison tables on boat's own pages contrast "Full VM, own kernel" (boat) with "Firecracker microVM" (E2B, Vercel). That suggests boat does not use Firecracker, but boat does not say what it uses.
- Not documented: per-VM chroot, cgroups, or a non-root VMM.
- On fallback machines the isolation layout is not documented. That the sandbox is a whole Hetzner cloud VM is a plausible inference, not a stated fact.
- The guest user `user` has **passwordless sudo**.
- An in-guest Boat agent listens on TCP 8911 and runs as `user`.
- Every sandbox, including "no-env" ones, carries a machine-scoped `ASCII_TOKEN`. That token can at least create `host` routes.
- Boat runs "abuse checks on the machine" even with monitoring off.

**Persistence**

- What a snapshot keeps:
  - `/home/user`
  - Docker named volumes
  - "your changes" in `/etc`, `/usr`, `/opt`, `/root` and `/srv`, cron tables, and the apt package list
- What it does not keep:
  - the base OS and boat's preinstalled tools (these come from boat's machine image, not the snapshot)
  - `~/.cache`
  - the Docker build cache
  - memory and running processes
- **A `/workspace` path at the filesystem root is not in the saved list**, so Rift's workspace must live under `/home/user/…`.
- File read/write APIs accept only paths under `/home/user` or `/tmp`.
- `.boxignore` (gitignore syntax) leaves paths out of snapshots.
- A stop is refused if the final snapshot fails. Billing pauses while it retries, and boat forces the stop after 3 days.
- Optional account- or sandbox-level settings: **zero data retention**, **snapshots off** and **monitoring off**.

**Sleep / idle**

- **Boat has no idle timer.** Its FAQ tells platforms to "run your own countdown" and call `stop` "between a few seconds and about two minutes after the agent finishes".
- The TTL deadline moves forward only while a `boat prompt` (boat's own harness driver) is running. **Exec commands and services do not extend it.**

**Wake**

- Fail-fast mode answers within ≈ 1.5 s with `503 no_ready_machine` if no warm machine of that type is free. That attempt does not count as a start.
- In the first seconds after a resume, commands may return the retryable `sandbox_restoring` error. Exec waits up to 60 s for the sandbox to be ready.
- The SSH host key changes on every resume (new machine). Boat's API supplies the new key.

**Networking**

- Each sandbox gets a public IPv4 or IPv6. SSH works with an authorized key, either directly or through an `sshEndpoint` host:port when the machine has no public IPv4 of its own.
- **Whether port 22 is open to the whole internet is not stated.**
- Egress is included up to 2 TB per sandbox per month.
- Inbound HTTPS uses `host <port>`, which gives `https://<sub>-<port>.on.boat.dev`. URLs are protected by a **stable** `_token` by default, with up to 50 ports per sandbox.
- Not documented: private networking, a VPC, static egress IPs, and custom domains (Freestyle's claim matches what the docs show).

**API / SDK**

- REST at `https://boat.dev/api/v1`, with bearer API keys that have fine-grained scopes (`exec`, `file.read`, `snapshot.read`, `sandbox.resume`, …) and presets.
- An `Idempotency-Key` header makes create and fork safe to retry.
- **TypeScript SDK `@boatdev/sdk` (MIT)** and a Python SDK.
- Webhooks: `sandbox.ready`, `hydrated`, `error`, `archived`, `degraded`, `recovered`.
- OpenTelemetry export.
- An OpenAPI spec is public at boat.dev/openapi.yaml.

**Exec and streaming**

- `POST /sandboxes/{id}/commands` runs synchronously with a timeout of 1–600 s (default 30).
- `stream: true` returns NDJSON frames: `started`, then `stdout`/`stderr`, then `exit`.
- `detached: true` returns a process id. `GET …/commands/{pid}/stream` follows it with byte offsets, heartbeats every 15 s, and a `reconnect` every 10 min, so it has no total time limit.
- Execution is "never retried automatically". A 502 means the command may already be running.

**File upload**

- `PUT /sandboxes/{id}/files` with `utf8` or base64 content.
- `boat scp`, plus artifact download.
- Snapshot file-tree and file-download APIs work **even while the sandbox is stopped**.

**Browser**

- Every sandbox has Chrome, an Xorg desktop at 1920×1080, Moonlight or VNC streaming, and a browser-only view with a selectable Chrome profile.
- The Cua driver is preinstalled and registered as MCP server `computer` (browser_navigate/click/type, screenshots).
- Desktop URLs carry a 10-minute token.

**Integrated agents (do not use for Rift)**

- `POST /prompt` drives Claude Code, Codex, pi, OpenCode and others, with conversations, events, steer and interrupt.
- Boat's **"connect subscription"** flow signs a Claude Pro/Max or ChatGPT account in on boat's dashboard, and "the server refreshes the token before every prompt". That means **boat stores and refreshes the provider tokens**, which conflicts with ADR-0016 driver 1 and with Anthropic's rule against third parties that "collect, store, or intermediate" Claude credentials.
- Rift must use only the CLI's own in-box sign-in, in a "safe for third parties" / `noEnv` environment.

**Auth / security / compliance**

- **SOC 2: "Not yet. SOC 2 is in progress"** (FAQ).
- **DPA:** "This policy is not a GDPR Article 28 DPA. If you need a DPA, email support@ascii.dev." Contents **not found**.
- **SLA:** none. The service is provided "as is", with uptime disclaimed.
- **Liability:** capped at the greater of $100 or fees paid in the prior 3 months.
- **Unilateral changes:** boat may change "regions, networking… APIs, and pricing".
- **Content access:** boat "may inspect, log, or act on customer content" for operations, abuse or legal reasons, and does not train models on it.
- **Governing law and disputes:** Delaware law, AAA arbitration.

**Licence / OSS**

- The service is proprietary.
- `@boatdev/sdk`, `boat-convex`, `eve-box` and `harbor-box` are **MIT**.
- `agent-server` ships only binary releases (`ascii-node-manager-linux-x64`) with an MIT LICENSE file. **No source.**
- **`optibox`** (a TypeScript "shared bridge answers while the private sandbox resumes" layer, very close to Rift's box manager) and `battleships` (a provider comparison) have **no licence**, so under AGENTS.md they are **reference only. Do not copy code.**
- `ariana-debugger` is AGPL-3.0 and irrelevant here.

## 4. Pricing, every line item (docs.boat.dev/pricing, billing, FAQ, templates)

| Item | Price |
|---|---|
| `small` 2 vCPU / 4 GB / 12 GB disk | **$0.018/h** (0.5 credit-s per s) |
| `default` 4 vCPU / 8 GB / 50 GB | $0.036/h |
| `large` 8 vCPU / 16 GB / 125 GB | $0.072/h |
| `xlarge` 16 vCPU / 32 GB / 251 GB | $0.200/h (needs the $100 plan or higher) |
| Billing granularity | Per second, only while running. A minimum billed increment is not stated |
| Stopped sandbox, automatic snapshots, IP address | $0 |
| Egress | Included up to 2 TB per sandbox per month. Beyond that: **not found** |
| Named snapshots (templates) | 10 free per account/org, then $1.70/month each, deducted daily |
| Plans | $20 / $100 / $500 / $2,000 per month. **Each plan's price comes back in full as sandbox time**: $1 = 100,000 `default`-seconds |
| Plan contents | $20: 100 at once, 12/60/200 starts per min/h/day · $100: 300, 30/210/840 · $500: 1,000, 65/420/1,680 · $2,000: 2,000, 90/600/2,400 |
| Unused plan time | Expires at month end |
| Credit packs | $20 = 2,000,000 s. **Never expire.** Spent after plan time. Auto-refill is available |
| Organizations | Limits are multiplied by **seat count**, and seats can be bought without people. **Price per seat: not found** (the card "pays the prorated difference") |
| Running out | 24 h grace, then sandboxes are stopped with a snapshot. Nothing is deleted |
| Free trial | 7 days / 25 compute hours, 2 at once, `small`/`default` only, auto-stop forced on with TTL ≤ 2 h. "Lasts until your first payment" |

**What the team's credits cover: not found.**

- Boat publishes no startup or partner credit programme.
- Its Terms say "credits, trials, promotions, gifted access… may expire, may be revoked for abuse, and have no cash value".
- Confirm with boat:
  - whether the credits pay the $20 plan minimum, or only usage beyond it
  - whether they lift trial limits (2 concurrent, TTL ≤ 2 h)
  - their expiry date

**On boat's "9–19× cheaper" claims.** Boat prices competitors at **100% CPU**. Rift's model assumes **10% active CPU** (§2 of the alternatives doc). Under that assumption the gap is far smaller:

- Vercel ≈ $1.09 per user per month against boat ≈ $0.29 (≈ 3.8×, calc).
- Fly `sin` ≈ $0.81 (≈ 2.8×, calc).

Boat's own table admits that a nearly idle sandbox can be cheaper on active-CPU providers.

**The sizes are not like for like.** Boat's smallest size is **2 vCPU / 4 GB**, twice Rift's assumed 1 vCPU / 2 GB. Nothing smaller is sold, so boat is costed below at double the resources.

## 5. Rift cost model applied

Assumptions are unchanged from [box-substrate-alternatives §2](box-substrate-alternatives.md#2-usage-assumptions-used-in-every-cost-table):

- 16 billed awake hours per user per month (15 h box + 1 h browser VM)
- 1 vCPU / 2 GB, so `small` on boat
- 1 GB workspace
- 30% of users awake at peak

**Per-user box cost (calc):** 16 h × $0.018 = **$0.288/month**. Storage, snapshots and IP add $0. Using 1 of our 10 free named snapshots each for the box template and the browser template adds $0.

### 5a. Start limits decide the plan (not compute)

Every wake (`resume`) and every browser-VM `create` counts as a machine start. Boat does not publish typical starts per user. Rift does not know its own figure yet either. So this section gives **break-even thresholds** rather than a guessed rate.

| Plan | Starts/day | Break-even starts per user per day at 10 / 30 / 100 / 300 users | Starts/hour | Starts/min |
|---|---|---|---|---|
| $20 | 200 | 20 / 6.7 / **2.0** / **0.67** | 60 | 12 |
| $100 | 840 | 84 / 28 / 8.4 / **2.8** | 210 | 30 |
| $500 | 1,680 | — / — / 16.8 / 5.6 | 420 | 65 |

**For scale (calc, not a forecast).** At base usage (30 min/day including a 10-min warm window) a user has roughly 2 box sessions a day, plus about 0.2 browser VMs a day. That is ≈ 2.2 starts per user per day. On that figure:

- **100 users** (≈ 220/day) are just over the $20 plan's 200/day.
- **300 users** (≈ 660/day) fit within the $100 plan.

**The burst limit can bind before the daily limit.**

- ADR-0016 §4 and §7 pre-assign a box ≈ 10 s before each routine.
- Same-timezone routines at :00 (morning brief, reminders) mean N starts in the same minute. On the $20 plan anything above **12 per minute** is refused with 429 until the window rolls.
- WhatsApp "typing…" pre-wakes count as starts even if no turn follows.
- **Requirement:** the box manager must stagger pre-wakes (spread routine pre-assignment over the preceding minutes) and rate-limit its own resumes.

**Browser VMs count against concurrency as well.** At 300 users in the high case (40% awake), boxes plus browser VMs can exceed 120 concurrent, which is above the $20 plan's cap of 100.

### 5b. Monthly box cost, base usage (16 awake h/user/month)

Rows other than boat are copied unchanged from [box-substrate-alternatives §4](box-substrate-alternatives.md#4-monthly-box-cost-by-provider-base-usage-16-awake-huser-month).

| Provider (region modelled) | Fixed | Per user (calc) | **10 users** | **30 users** | **100 users** | **300 users** |
|---|---|---|---|---|---|---|
| **boat** (EU only; `small` = 2 vCPU / 4 GB) | $20 plan (fully returned as usage) | ≈ $0.29 | **$20** | **$20** | **≈ $29** if starts stay ≤ 200/day (≤ 2.0/user/day): $20 plan + $8.80 overage via auto-pay or packs (first-month cash can be $40 if a whole $20 pack is bought) · **$100** ($100 plan) above that† | **$100** (if ≤ 2.8 starts/user/day and ≤ 300 concurrent) · **$500** if starts are higher† |
| Maritime, browser VMs as a small pool | Plan | flat | **$20** (Starter) | **$40** Starter + 13 extra (queues at 6–12 awake vs cap 5) · **$100** Growth (no queue) | **$106** Growth + 5 extra (queues above 25 awake) · $500 Scale | **$500** Scale (queues above 60 awake) |
| **Vercel Sandbox** (`iad1` rates; `sin1` rates not readable, uplift unknown) | $20 Pro (includes $20) | ≈ $1.09 | **$20** | **$33** | **$109** | **$327** |
| **Fly.io Machines** (`sin`) + $3 egress-proxy machine | — | ≈ $0.81 | **$11** | **$27** | **$84** | **$246** |
| Daytona (US/EU) | — | ≈ $1.32 | $13 | $40 | $132 | $396 |
| E2B (US) | $0 Hobby → $150 Pro when > 20 concurrent; Pro+ $650 when > 100 | ≈ $1.32 | $13 | $40 | $282 | $546 (Pro, ≤ 100 awake) – $1,046 (Pro+, 90–120 awake) |

† **Seat option (unverified).** An organization's limits multiply by seat count. A 2-seat org on the $20 plan gets 400 starts/day, and a 5-seat org gets 1,000/day. If a seat costs $20 and returns as usage (not stated), 100 users would cost ≈ $40 and 300 users ≈ $100. **Seat pricing: not found.**

**Total infra (boxes + control plane ≈ $41: t4g.medium $31 + ≈ $10 misc), base usage:**

| | 10 users | 30 users | 100 users |
|---|---|---|---|
| **boat** | **$61** | **$61** | ≈ $70 (≤ 2.0 starts/user/day) – $141 ($100 plan) |
| Maritime | $61 | $81 (queues) / $141 (Growth) | — |
| Vercel (`iad1` rates) | $61 | $74 | — |
| Fly `sin` | $52 | $68 | — |

At 30 users boat is the cheapest of the five providers compared here, at ≈ $61 total against $68 for Fly and $74 for Vercel. Sprites, Northflank and Railway also reach ≈ $61 in the alternatives doc. **boat is the only one of these five that runs outside both Singapore and the US.** It adds a Singapore–EU round trip on every hop: typically ~160–250 ms by public figures, not measured here (spike item 2, see §7).

**High usage (48 awake h/user/month), 30 / 100 users:**

| Provider | 30 users | 100 users |
|---|---|---|
| **boat** (48 × $0.018 = $0.86/user, calc) | **≈ $26** ($25.9 usage = $20 plan + $5.9 overage; first-month cash $40 if a whole pack is bought) | **$100** ($86 usage, inside the $100 plan) |
| Fly `sin` | $49 | $156 |
| Sprites | $56 | $185 |
| Vercel | $86 | $285 |
| E2B / Daytona | $119 | $397–547 |
| Maritime | $100 (Growth) | $106 with queueing, or $500 (Scale) |

**Credits.** If the team's credits pay the plan minimum, boat costs **$0** in cash until they run out at any of these sizes. Credit size and expiry are unknown (§4).

## 6. Fit against ADR-0016

### 6a. §6 filters from the alternatives doc

| Filter | boat | Note |
|---|---|---|
| (1) ≤ $60 total infra at 10–30 users | ✓ (≈ $61 at both) | Same as Maritime and Vercel at 10 users. Cheapest at 30 |
| (2) Singapore region | ✗ | EU only (DE/FI/FR) |
| (3) Egress enforced outside the guest | ✗ | Only iptables inside the guest. Root is available to whoever controls `user` unless we take sudo away |
| (4) Persistent workspace across sleep | ✓ with caveat | Free snapshots. The Terms' "≈ 30 days" retention conflicts with the docs |
| (5) Firecracker-class isolation | ~ | Hardware-virtualised KVM VM, but the VMM is unnamed and jailer details are absent. Fallback hosts are Hetzner cloud VMs |
| (6) Wake 1–2 s | ? / likely ✗ | "A few seconds", filesystem restore plus reboot. Not quantified |
| **Overall** | **Partial** | Same tier as Fly.io, but without Singapore or memory-restore wake |

### 6b. ADR-0016 requirement by requirement

| Requirement (ADR-0016) | Supported? | Evidence / what we would do |
|---|---|---|
| §1 Box = disposable VM running the box agent + unmodified CLI | **Yes** | Ubuntu VM with root and systemd. Run the box agent as an enabled systemd unit so it comes back after every resume (docs `always-on-services`) |
| §1 Durable per-user workspace, never shared | **Yes**, under `/home/user/…` | One sandbox per user. Set `CLAUDE_CONFIG_DIR=/home/user/workspace/.claude` and `CODEX_HOME=/home/user/workspace/.codex`. `/workspace` at root is **not** in the documented snapshot set |
| §1 Box disposable, rebuilt from image at any time | **Partial** | The box **is** the persistent disk: resume restores `/etc`, `/usr`, `/opt` changes and systemd units. "Fresh box over durable workspace" needs a periodic re-fork from the template plus a workspace copy (spike) |
| §2 `GET /health`, `/auth/*`, `POST /turn` (streamed), `POST /cancel` | **Yes, two ways** | (a) Box manager → Boat API exec with `stream:true`, or `detached` + attach stream, so the box needs no inbound port. (b) Box agent behind `host <port> --private` (stable token URL). Prefer (a) to meet "no inbound except box manager" |
| §2 Box agent never returns credential files | **Our code**, but **Boat APIs can read them** | Any Boat key with `exec`, `file.read` or `snapshot.read` scope can read `.credentials.json`, including from a stopped sandbox's snapshot. Template deploys need `snapshot.read` too. Keep the box manager's key scopes minimal and never log file reads |
| §2a Pinned, unmodified CLI versions | **Partial** | Claude Code and Codex are preinstalled from **boat's machine image** (outside the snapshot, updated by boat). Install pinned copies in `~/.local/bin` and call them by absolute path. The OS layer remains boat's |
| §2a Env allowlist strips provider keys | **Yes, plus one** | Use a `noEnv` / "safe for third parties" environment. Also strip `ASCII_TOKEN` and `BOAT_ID` from the CLI's environment |
| §3 User signs in through the provider's own flow; Rift never stores tokens | **Yes, if we avoid boat's subscription feature** | Run `claude auth login` / `codex login --device-auth` inside the box. **Never** use boat's Agents-tab "connect subscription": boat stores and refreshes those tokens server-side |
| §3 Q1 alternative: one signed, single-use, ~10-min URL served by the box | **Partial** | `host --private` gives an HTTPS URL with a **stable** token. Single use and expiry must be enforced by the box agent, with `host hide` afterwards |
| §4 Wake ≤ ~1.5 s; p50 first reply < 6 s | **Unknown / likely misses 1.5 s** | Placement < 1 s, then "a few seconds" to ready, then box agent and Node start, then the CLI. No memory restore. Measure. boat's [optibox](https://github.com/ariana-dot-dev/optibox) pattern (a shared no-tools model answers while the box resumes) matches ADR-0016's `fast`-role mitigation; read it as reference only (no licence) |
| §4.6 No replay; `interrupted` on box loss | **Yes, with care** | Exec is "never retried automatically", and a 502 means the command may already be running, which matches our rule. **TTL caveat:** a turn run through exec does not extend the auto-stop deadline. The box manager must `PATCH ttlSeconds` per turn or use `null` plus its own reaper |
| §4 Keep warm for a 10-min idle window, then reap | **Yes (our timer)** | No idle timer at boat. The box manager calls `stop`. Set a TTL as a safety net |
| §5 CLI memory off, no Bash/Web tools | **Yes** | Our config. Boat's preinstalled `computer` MCP and AGENTS.md defaults apply only to `boat prompt`, which we don't use. Remove or ignore them in the template |
| §6 Compute: one VM per user, never shared | **Yes** | One sandbox per user. Boat recommends this for per-user keys |
| §6 Host: jailer, non-root VMM, chroot, cgroups | **Not documented** | VMM and jailer not named. Fallback on Hetzner cloud VMs |
| §6 Network: default-deny egress; allow only provider and toolhost endpoints | **No (platform)** · guest-only possible | Public IP plus full outbound internet. We would need to: run the CLI as a **separate unprivileged user without sudo**; set an iptables owner-match default-deny for that user, keeping boat's WireGuard endpoint and TCP 8911 working; route the CLI's HTTPS through an in-box or remote SNI-allowlist proxy. Weaker than host-side enforcement; needs a pen-test item (same as the Fly fallback) |
| §6 No inbound except from the box manager | **Partial** | Every sandbox has a public IPv4/IPv6 and accepts SSH with authorized keys. Exposure of port 22 to the internet is not stated (spike). `host` routes are opt-in. `ASCII_TOKEN` in the guest can create routes |
| §6 Resources: per-box vCPU/RAM caps | **Yes** | Fixed sizes. Per-member caps exist for orgs |
| §6 Lifecycle: state destroyed after use, warm pool never recycled | **No (by design)** | Stop/resume keeps the whole disk on a new machine. Fresh-box semantics need a re-fork from the template |
| §6a Browser VMs created per task, deleted afterwards | **Yes** | `create --from browser-template --type small --no-snapshots --ttl 900` then `delete`. No slot churn, unlike Maritime. Chrome, CDP and the Cua MCP are preinstalled. **Counts as a start** (§5a) |
| §6a Toolhost reachable over the internet behind Cloudflare with turn-token auth | **Yes** | Same as Maritime: outbound HTTPS from the EU to the Singapore toolhost |
| §6a Concurrency cap | **Better than Maritime** | 100 concurrent on $20 vs Maritime's 5. The binding limit becomes **starts per min/h/day** |
| Driver 6: own the data region (Singapore) | **No** | Workspace (CLI transcripts with personal and Gmail-derived content, provider sign-in) and exec history would sit in the EU. A new sub-processor (Dedale AI, Corp., with OVH, Hetzner and Cloudflare) must be disclosed (Q25) |
| Validation: two users can't read each other's workspace; egress outside the allowlist fails; no credentials in Rift logs | **Testable** | Spike items 4–7 in §10 |

## 7. Better, worse, different

**Better than the alternatives**

- **Price.** Lowest per-user cost and the largest concurrency allowance at the entry plan: 100 vs Maritime's 5 and E2B Hobby's 20.
- **Storage.** Free, unlimited snapshots and no storage line items.
- **Plan fee.** The $20 plan is fully returned as usage.
- **Ready-made box.** A full Ubuntu VM with root, systemd, Docker, Chrome, a desktop, and Claude Code / Codex preinstalled. The box image is "template + fork", with no custom image pipeline.
- **API quality is good for our pattern:**
  - idempotent create
  - fail-fast placement
  - exec with NDJSON streaming and resumable attach
  - webhooks (`ready`, `hydrated`, `degraded`)
  - per-sandbox usage meter
  - lazy hydration with a learned "playbook" of first-opened files
- **Browser VMs** are cheap and disposable, with a human-viewable stream useful for ADR-0018 takeover.
- **No session cap.**

**Worse**

- **Region.** EU only. Every turn crosses Singapore → EU (box manager → box), and every MCP tool call crosses EU → Singapore (CLI → toolhost). Public SG–Frankfurt round trips are typically ~160–250 ms (public figure, not measured here; spike item 2). Boat itself quotes 100–200 ms for US/LatAm → EU.
- **No host-side egress control** (Vercel, E2B, Sprites, Modal and Cloudflare have it).
- **Wake.** Filesystem-only resume, unquantified. Fly suspend and E2B/Maritime memory snapshots resume in about 1 s or less.
- **Maturity and assurances.**
  - three people, YC F26, renamed four weeks ago
  - no SOC 2, no published DPA, no SLA
  - status page empty
  - tiny liability cap
  - Terms let boat change regions or pricing
- **Capacity fallback** to slower Hetzner cloud VMs silently changes performance (≈ 3× slower on boat's own benchmark).
- **Retention** conflict between the docs and the Terms (≈ 30 days).
- **By default boat stores exec commands and output for 90 days** (turn content). Monitoring must be off.

**Different**

- **Billing.** Flat per-size wall-clock price, not active-CPU. Idle-but-awake minutes cost the same as busy ones, but at $0.018/h that barely matters.
- **Limits.** The binding constraint is **machine starts**, not concurrency or storage.
- **Boat ships its own agent harness** (`boat prompt`, conversations, the subscription connect flow). Rift should ignore it and use boat as a raw VM.

## 8. Risks

| Risk | Likelihood / impact | Mitigation |
|---|---|---|
| Data residency: personal data and provider sign-in in the EU, not Singapore (driver 6, Q25) | Certain / High (product and consent) | ADR amendment + founders' sign-off. Disclose the sub-processor. Get a DPA signed. Turn monitoring off |
| Guest-only egress control is bypassed by a compromised or prompt-injected CLI | Medium / High | Unprivileged CLI user without sudo; owner-match iptables; SNI-allowlist proxy; pen test. Or keep boat out of production |
| Snapshot retention ≈ 30 days per the Terms wipes a quiet user's sign-in | Medium / Low–Medium (re-login only; Postgres is the system of record) | Written confirmation from boat. Detect `auth.required` and send a reconnect link (already in ADR §3) |
| Wake misses the latency target | Medium / Medium | Measure. Shared fast-model bridge (ADR `fast` role). Pre-wake with staggering |
| Start-rate 429s at routine peaks | Medium / Medium | Stagger pre-wakes. Fail-fast plus retry. Plan or seat sizing per §5a |
| Vendor risk (3-person seed company, rename churn, "Sunset" header on legacy APIs, unilateral change rights) | Medium / High | Keep the box-manager interface (ADR §7). Keep Fly/Vercel adapters viable. Never rely on boat-only features (`boat prompt`, conversations) |
| Credentials readable through Boat APIs by any over-scoped key | Low / High | Minimal key scopes. Separate keys for box manager and template ops. Audit `GET /api-keys/{id}/usage` |
| Boat image updates change the preinstalled CLI or OS under us | Medium / Low | Pinned CLIs in `~/.local/bin`. Replay tests on resume |
| Hetzner fallback machines: different isolation layout and 3× slower | Low–Medium / Medium | Ask boat. Use `failFast` for latency; note fallback in telemetry if detectable |
| Credits expire, or don't cover the plan fee | Unknown / Low | Confirm terms in writing before planning around them |

## 9. Questions to put to boat (send before the spike)

1. Which VMM/hypervisor is used? Is there a jailer-equivalent: non-root VMM, chroot, cgroups, seccomp? What is the isolation on Hetzner fallback machines?
2. **Singapore/APAC region: date, or at least intent?** Can a dedicated or BYO-host deployment run in `ap-southeast-1`?
3. Platform-level egress allowlist or deny (host-side): exists, planned, or available on request?
4. Can inbound SSH/22 and the public IP be disabled per sandbox?
5. Snapshot retention: docs ("life of the sandbox") vs Terms ("≈ 30 days"). Which binds, and can it be contractually "until deleted"?
6. DPA (GDPR Art. 28 + Singapore PDPA transfer terms), sub-processor list, SOC 2 timeline, incident history, SLA.
7. Seat price for organizations. Can start limits be raised without seats ("committed accounts")?
8. **Our credits:** amount, expiry, whether they pay the plan minimum, whether trial limits apply.
9. Can the `ASCII_TOKEN` be disabled, or scoped to read-only, inside sandboxes? What can it do?
10. Base image update cadence, and whether a sandbox can pin an image version.

## 10. What to verify in a spike (uses the credits)

| # | Check | Pass criterion |
|---|---|---|
| 1 | Resume → box agent `/health` → first CLI token, p50/p95 over 50 runs, from a Singapore client; separately, fresh `create --from template` | Report numbers. ADR: p50 first reply < 6 s when cold, < 4 s when warm |
| 2 | Singapore ↔ EU round trip: box-manager exec stream latency; CLI → toolhost MCP call latency per tool call | Report. Estimate the turn overhead for a typical 5-tool turn |
| 3 | Claude `auth login` and Codex `--device-auth` inside the box. Credentials land under `/home/user/workspace/…`, survive stop → resume → fork, and nothing lands in `~/.cache` | Signed in after resume. Nothing sign-in-related in unsaved paths |
| 4 | Egress lockdown: CLI user without sudo; iptables owner-match default-deny + SNI proxy; attempt bypasses (raw sockets, DNS tunnelling, IPv6, Docker) | Only the allowlist reachable. Boat health stays `ok` (not `degraded`) |
| 5 | Inbound exposure: port scan the public IPv4/IPv6 | Only what we opened. Document whether 22 is reachable |
| 6 | Two sandboxes under one account cannot reach each other (public IPs, any shared network) | No connectivity |
| 7 | Monitoring off + snapshots on: confirm the command history is empty and the turn prompt (written as a file) is not retained | `409 monitoring_off` on the history endpoints |
| 8 | TTL behaviour: a 15-min detached turn on a sandbox with a 10-min TTL, with and without `PATCH ttlSeconds` | No mid-turn stop when extended |
| 9 | Start-limit behaviour: 20 resumes in 1 minute on the $20 plan; `failFast` | Observe the 429 shape. Box manager backs off correctly |
| 10 | Browser VM: `create --from browser-template --no-snapshots`, drive Chrome over CDP, delete; time to CDP-ready | Report seconds. Snapshot data deleted |
| 11 | Re-fork hygiene: fork a fresh box from the template and move the workspace (tar over exec or file APIs); time and cost | Feasible within the warm window |
| 12 | Stop with the CLI mid-write: workspace integrity after resume | No corrupted sign-in or session files |

## 11. If the team wants to use boat anyway

Lowest-risk use, with no ADR change:

- **M0 spike and dev/staging boxes** behind the existing box-manager interface. This exercises the same contract (§2), driver (§2a) and sign-in (§3) that every substrate needs, at near-zero cash cost.
- **Per-task browser VM experiments** (ADR-0018) on fictional accounts.

Production use for real Rift users needs an ADR-0016 amendment that explicitly accepts:

- EU hosting
- guest-enforced egress
- KVM-VM-not-Firecracker isolation
- the vendor's assurance level

It also needs Harshith's and the founders' sign-off. This page does not make that call.

## 12. Sources (all checked 2026-10-12)

**boat site and docs**
- Home and machine-readable summary: https://boat.dev/ · https://boat.dev/llms.txt · https://boat.dev/sitemap.xml
- Docs index: https://docs.boat.dev/llms.txt
- Pricing and limits: https://docs.boat.dev/pricing.md
- Billing: https://docs.boat.dev/billing.md
- FAQ (regions, SOC 2, idle, wake): https://docs.boat.dev/faq.md
- Machines: https://docs.boat.dev/machines.md · https://docs.boat.dev/machines/virtualization.md · https://docs.boat.dev/machines/fail-fast.md · https://docs.boat.dev/machines/tools.md
- Snapshots: https://docs.boat.dev/snapshots.md · https://docs.boat.dev/snapshots/whats-saved.md · https://docs.boat.dev/snapshots/stop.md · https://docs.boat.dev/snapshots/resume-and-fork.md · https://docs.boat.dev/snapshots/templates.md
- Data retention: https://docs.boat.dev/data-retention.md · https://docs.boat.dev/data-retention/zero-data-retention.md · https://docs.boat.dev/data-retention/snapshots-and-monitoring-off.md
- Auto-stop: https://docs.boat.dev/long-running-tasks/auto-stop.md · Always-on services: https://docs.boat.dev/long-running-tasks/always-on-services.md
- Platform guide: https://docs.boat.dev/platform-guide.md · https://docs.boat.dev/platform-guide/patterns.md · https://docs.boat.dev/platform-guide/agents.md · https://docs.boat.dev/platform-guide/templates-and-sizing.md
- Keys and subscriptions: https://docs.boat.dev/integrated-agents/keys.md · Computer use: https://docs.boat.dev/integrated-agents/computer-use.md
- Environments and access: https://docs.boat.dev/environments.md · https://docs.boat.dev/environments/access.md · https://docs.boat.dev/environments/secrets.md · https://docs.boat.dev/environments/versions.md
- Networking: https://docs.boat.dev/ssh-access.md · https://docs.boat.dev/hosting.md · https://docs.boat.dev/hosting/how-it-works.md · https://docs.boat.dev/hosting/firewall.md
- Desktop: https://docs.boat.dev/desktop-streaming/urls-and-security.md · https://docs.boat.dev/desktop-streaming/browser-only.md
- API: https://docs.boat.dev/api/v1.md · https://docs.boat.dev/api/reference/agent/execute-sandbox-command.md · https://docs.boat.dev/api/reference/agent/attach-command.md · https://boat.dev/openapi.yaml
- API keys and scopes: https://docs.boat.dev/api-keys/scopes.md · Webhooks: https://docs.boat.dev/webhooks.md
- Organizations: https://docs.boat.dev/organizations/seats-and-limits.md
- TypeScript SDK: https://docs.boat.dev/sdks/typescript.md · https://www.npmjs.com/package/@boatdev/sdk
- Rename: https://docs.boat.dev/migrating-from-box.md
- Legal: https://boat.dev/privacy · https://boat.dev/terms
- Compare and blog (vendor claims): https://boat.dev/compare · https://boat.dev/blog/containers-vs-vms · https://boat.dev/blog/integration-benchmark
- Status: https://status.ascii.dev (no data shown)

**Company and GitHub**
- YC: https://www.ycombinator.com/companies/boat
- GitHub org: https://github.com/ariana-dot-dev (optibox, agent-server, battleships, boat-convex)
- Vendor benchmark: https://github.com/AnicetNgrt/hpc-sandbox-benchmarks

**Third-party**
- Freestyle (competitor), 2026-10-04: https://www.freestyle.sh/blog/product/boat-dev-vs-freestyle
- sandbox.watch: https://sandbox.watch/p/box-by-ascii
- hellostack: https://hellostack.io/ai-sandboxes/boat
- X: https://x.com/boatdotdev (not readable: HTTP 402)

**Rift**
- [ADR-0016](../adr/0016-agent-box-runtime.md)
- [box-substrate-alternatives.md](box-substrate-alternatives.md)
