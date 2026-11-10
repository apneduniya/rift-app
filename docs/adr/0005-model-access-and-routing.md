# ADR-0005: Run each user's agent on their own connected Claude Code or Codex account; Rift keys only for onboarding and internal tasks

- **Status:** Accepted (Adarsh, 2026-10-12, go-ahead to build). Connection runs through the box driver's sign-in link (ADR-0016 §2a, §3); provider-terms review deferred, not blocking ([Q1](../open-questions.md))
- **Date:** 2026-10-11
- **Deciders:** Adarsh (technical), founders (terms risk, commercial impact)
- **Notion record:** continues DEC-2 (users bring their own Claude/ChatGPT plan) in a new form; keeps DEC-5 and DEC-12
- **Related:** RIFT-22 (OpenRouter onboarding model), DEC-20 (usage display)

## Context

- **DEC-2** (users bring their own Claude/ChatGPT login; terms risk accepted) conflicts with current provider terms as written:
  - Anthropic's Claude Code legal page: "Anthropic does not permit third-party developers to offer Claude.ai login into their own applications, or to route requests through Free, Pro, or Max plan credentials on behalf of their users… developers may not collect, store, or intermediate Claude.ai credentials or session tokens — sign-in to a Claude account must complete through Anthropic's own flow." Products using the Agent SDK "should use API key authentication". Enforcement began January 2026.
  - **Narrow exception:** under the Commercial Terms, a platform may host the *unmodified* Claude Code binary ("in hosted sandboxes or other agent infrastructure") and an end user may sign in to it with their own subscription; the platform may not "pay for, resell, or intermediate" that usage. Pro/Max limits "assume ordinary, individual usage". Whether Rift's own agent loop may drive a user's hosted Claude Code session is not stated; Anthropic directs such questions to sales.
  - OpenAI's "Sign in with ChatGPT" lets users spend their ChatGPT plan in partner apps; paid or hosted apps must join a waitlist.
- **DEC-5** (charge for runtime and memory, not model usage) holds if users' own plans pay for the main agent; Rift still pays for onboarding and internal tasks.
- **DEC-12** (Claude first; cheap OpenRouter model before a user is activated; users never pick a model; model layer swappable; no Bedrock) stays valid.
- Current Claude API prices per million tokens (input/output): Opus 5.5 $4/$20, Sonnet 5.5 $2/$10, Haiku 5.5 $0.10/$0.50; cache reads are ~5–10% of input price; minimum cacheable prompt 512 tokens ([platform-constraints §5](../research/platform-constraints.md)).
- First-party inference location can be `global` or `us` only; no Singapore/India pinning.

## Decision drivers

1. Users' own plans pay for the main agent (DEC-2, DEC-5).
2. Stay as close as possible to provider terms; know exactly where we are outside them.
3. Quality for conversation and planning; speed for classification.
4. Swap providers by configuration, not code (RIFT-22 acceptance).

## Decision

Direction from the tech lead (2026-10-11). Items marked **TBD** wait for Adarsh's design input on how users connect.

0. **Zero Rift tokens for chat (Adarsh, 2026-10-12).** Rift's own keys answer no user messages: setup chat is a fixed script in the gateway (no model), plan-limit and sign-out cases get canned notices, and background work runs in the user's box or as plain code. Details and copy: [pre-plan-chat.md](../research/pre-plan-chat.md). Remaining Rift-paid costs are speech-to-text, embeddings and box compute. DEC-12 / RIFT-22 (OpenRouter onboarding model) need a founders' DEC to close.
0a. **Connecting the user's own plan is mandatory (Adarsh, 2026-10-12).** Nobody uses Rift without an account and a connected Claude (Pro/Max) or ChatGPT/Codex plan. Rift's own keys guide onboarding, run background roles (`fast`) and cover a capped fallback when a connected plan is temporarily out; they never run an ongoing assistant for someone with no plan.
   - **Plan scope: per person or per household (Adarsh, 2026-10-12).** A connected plan belongs to one adult (the plan owner) and can serve only them, or be shared with their household. A household member without their own plan uses the household plan; anyone may later connect their own, which then takes precedence for their turns. The plan owner sees that others use it (not what they asked) and can stop sharing at any time. Usage limits are shared, so the box manager queues per plan, and the plan owner's own messages go first. Note for the compliance revisit: provider consumer terms are per individual account.
   - **Who shares, and children (Adarsh, 2026-10-17, Otie roles).** Only the admin or co-admin can share their plan with the family. Anyone, teens included, may connect their own plan, which then takes precedence for their turns. Children with a phone (Flow C) skip the AI-plan step and run on a parent's shared plan, as do the scheduled jobs for parent-managed child profiles. The founders accept the provider-terms risk of a child using a parent's plan; this needs a DEC entry in Notion. *As built (feat/otie-foundation, 2026-10-17):* a trigger on `ai_plans` refuses sharing unless the owner is the family's admin or co-admin (ADR-0021); the AI-plan step offers "Share with my family" to parents only; turns use the person's own plan first, else one a parent shared (`box_for_turn`). *Fix (OT-057, 2026-11-09):* an adult or co-admin whose family shares a plan may finish the AI-plan step without one of their own; the step says which plan the family shares and that their own goes first. Without their own plan, the runs that read their mail (profile scan, mail alerts, school mail) don't run (ADR-0023).
   - **Choosing between two plans (fix/run2-findings, 2026-10-18; live run 2).** A person may hold one Claude and one ChatGPT plan; `ai_plans_one_live_per_provider_uq` already allowed this. Until now, which one a turn used was undefined.
     - **Adding a plan.** Any member who has finished sign-up adds the other provider in **Settings → AI plan**, or signs a signed-out plan back in there. Children are included (fix/run2-leftovers): anyone who signs in may connect a plan of their own, which then goes first for their turns. It uses the same real sign-in in their own box as the sign-up step (`PlanConnect` with session-checked actions). A new plan is never shared. Only a parent can share theirs, on Connections, and the sharing trigger refuses a child's. A child profile has no account and connects nothing.
     - **"Otie uses first".** With two connected plans of their own, Settings offers this choice (`ai_plans.preferred`, migration 0086). With no choice made, the plan connected first goes first (`created_at`). This picks a plan, not a model: Otie still picks the model for each task.
     - **The selection rule** is one function, `choosePlanProvider` in `@rift/db`, used by chat turns, routines, the gateway's box wake and media hand-off, and (own plans only) the profile scan and school mail runs. It considers only connected plans, so a signed-out plan is skipped. It orders them:
       1. the person's own plans before a plan a parent shares;
       2. a plan not at its usage limit;
       3. the preferred plan;
       4. the plan connected first.
     - **How a plan is marked limited.** The worker reads the box's `rate_limits` events: Claude `status: "rejected"`, or a Codex window at 100%. It stores the reset time on the person's own plan (`ai_plans.limited_until`; an hour if no reset is known) and clears it when the CLI reports the plan usable. One turn can report several windows: once any window says the plan is limited, the plan stays limited until the latest reset. A shared plan is never marked from someone else's turn.
     - **The fallback applies from the next turn.** The turn that hit the limit or the sign-out is not re-run, because its tools may already have acted. It gets its usual note (the reconnect link, or "something went wrong").
     - The reconnect page offers the signed-out plan even when the other one is still connected.
     - **Codex's usage-limit error.** Codex's `usageLimitExceeded` (an `error` notification, or a failed `turn/completed`) is mapped in the agent driver to a `rate_limits` event with `status: "rejected"` (fix/run2-leftovers; it reaches Boat with the next box image). Codex gives the reset time only in words, so the worker tries the plan again after an hour, or sooner if a rate-limit update says it's usable.
1. **Primary path: user-connected provider account.**
   - The backend generates the provider's own login link (Claude Code or Codex sign-in) and sends it in chat as a signed Rift link.
   - The user completes sign-in on the provider's page. Credentials are held only inside that user's provider session and never enter Rift's database, logs or model context.
   - The user's agent turns (`conversation`, `deep` roles) then run through that session.
   - **Runtime designed in [ADR-0016](0016-agent-box-runtime.md)** (per-user box running the unmodified CLI, tools via Rift's MCP toolhost). Remaining TBD: where each session lives (likely a per-user sandbox running the *unmodified* CLI, which amends ADR-0004's "no per-tenant containers"); how Rift's tools are exposed to the session (likely an MCP server calling back into Rift with a scoped, short-lived token, so Google tokens still stay server-side); warm/cold session handling and latency targets; reconnect when a session expires.
2. **Rift-owned keys stay for a few roles:**

   | Role | Use | Runs on |
   |---|---|---|
   | `onboarding` | **not a model role any more**: a fixed setup script in the gateway (pre-plan-chat §3) | no model |
   | `fast` | routing, notification gate, memory extraction, auto-review | small model, Rift key (keeps background work off the user's plan) |
| `automation` | routines and one-shot recipes (morning brief, first-run read of Google, weekly review) | user's connected plan in their box; **no Rift fallback** — when the plan is out, the run waits for the reset, and the morning brief degrades to a calendar-only version built in code (Adarsh, 2026-10-12) |
   | `conversation`, `deep`, `vision` | the user's agent | user's connected Claude Code / Codex account; Rift-key fallback **TBD** (on/off, budget) |

3. **Model router in `packages/models`** keeps roles, not providers, in code, so a user-connected session and an API-key provider are interchangeable behind one interface.
3a. **Fallback budget: $0 (Adarsh, 2026-10-12; was $1/user/month).** No Rift-keyed fallback; a plan at its limit gets a canned notice and the message is answered after the reset. The text below is kept for history. After the cap Rift answers only with the onboarding model and asks the user to reconnect or upgrade their own plan. A global monthly cap stops all Rift-paid fallback at a set amount and alerts the team.
4. **Prompt caching and metering:** cache-stable prompts as in the architecture; every call writes a `usage_event`. For user-connected sessions we record what the CLI reports and never show invented remaining-usage numbers (DEC-20).
5. **Data handling:** no-training / zero-retention settings on Rift keys; consent notices say the user's own provider account processes their agent's requests.

## Consequences

- Positive: users' plans carry most model cost (DEC-5 holds); Claude or Codex as each user prefers.
- Negative / accepted risks (need founders' sign-off, Q1):
  - **Claude:** Anthropic forbids routing requests through users' Free/Pro/Max credentials and collecting, storing or intermediating Claude.ai tokens; Agent SDK products "should use API key authentication". The exception covers hosting the unmodified Claude Code binary that a user signs in to through Anthropic's own flow, without Rift paying for, reselling or intermediating usage. Rift's agent driving that session is not covered by the published text; Anthropic says to contact sales. Enforcement may come "without prior notice".
  - **Codex/ChatGPT:** Codex docs point programmatic use to API keys; OpenAI's sanctioned route for hosted apps (Sign in with ChatGPT) requires waitlist approval.
  - Pro/Max limits "assume ordinary, individual usage"; an always-on agent may hit limits or be flagged.
  - Per-user sessions bring back per-user compute and cold-start latency (the problem measured with OpenClaw).
- Follow-ups: ADR-0016 (box runtime, done as Proposed) and its substrate spike; founders sign off on terms risk (Q1); apply to OpenAI's Sign in with ChatGPT and ask Anthropic in writing, to reduce the risk over time.

## Validation

- Cost per weekly active user and cache hit rate on the ops dashboard.
- Eval suite per role before switching any default model.

## References

- [Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) · [Claude pricing](https://platform.claude.com/docs/en/about-claude/pricing) · [Prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)
- [OpenAI Sign in with ChatGPT](https://developers.openai.com/siwc/quickstart)
- [Vercel AI SDK](https://github.com/vercel/ai) · [OpenRouter AI SDK provider](https://github.com/OpenRouterTeam/ai-sdk-provider) (Apache-2.0)
