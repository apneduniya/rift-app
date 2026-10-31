# ADR-0018: Give the agent a browser in a separate per-task micro-VM, driven through the toolhost, with secret redaction

- **Status:** Accepted (Adarsh, 2026-10-17): the browser runs in its own per-task VM, never in the family box. Otie MVP school portals and booking use it
- **Date:** 2026-10-11
- **Deciders:** Adarsh
- **Notion record:** follows from the Vault brief (v1 scope chosen 2026-10-11); amends ADR-0004 ("no browser in v1") and the PRD out-of-scope list
- **Related:** ADR-0016 (box fleet), ADR-0017 (vault), ADR-0010 (action policy)


> **As built (2026-10-18):** the per-task browser VM, runner, redaction and Flow E1 for school portals are recorded in [ADR-0025](0025-vault-and-school-portal-browser.md).
>
> **As built (2026-10-31):** the model-driven tools of §2 for bookings, without vault fills or screenshots, one VM per person made by the toolhost, are recorded in [ADR-0033](0033-browser-for-bookings.md).

## Decision record (2026-10-17, Otie MVP)

The Otie MVP scope (16 Oct) needs a browser for school portals (MIMS first) and booking, without saying where it runs. Adarsh confirmed it runs in a **separate per-task VM**, not in the household box (ADR-0016):

1. **Secrets stay away from the AI.** Vault passwords and cards are typed into pages by the browser runner. The family box's CLIs can read files and memory there, and Codex can read the whole box (ADR-0016 §8).
2. **Egress.** The family box is allowlisted to the AI providers and our toolhost; the browser needs the open web. Keeping them apart preserves the box's exfiltration control against prompt injection.
3. **Blast radius.** A hostile page or browser exploit costs one throwaway VM, not every member's AI sign-ins and memory.
4. **Resources.** Chromium (0.5–1.5 GB and up) stays out of the family box (4–16 GB, sized per start since 2026-10-18, ADR-0016) that runs Whisper and the CLIs.

The cost is a few seconds to start a VM per task, billed only while it runs (about $0.002 for 3 minutes on a Boat `default`). The browser VM is created through the same provider-neutral box interface (packages/box-manager), so it is not tied to Boat. Singpass or code checks are handed to the parent's phone (Flow E1).

## Context

The Vault is useless without a browser: a saved login must be used somewhere, and "sign in once to check" needs one. The lecture's resolution ladder ends in a browser/computer when no API exists. ADR-0004 had excluded browsers in v1; the Vault decision reverses that.

Where the browser runs matters. If it runs inside the user's box (ADR-0016), the secret the filler types would sit in the same VM as Claude Code/Codex, whose file tools could read process memory dumps, profile files or logs. The rule "Rift cannot read a secret" means **the browser must not share a VM with the model's CLI.**

Browser automation tools give the model screenshots, HTML and the accessibility tree; a filled field can appear in any of them (the brief's main engineering risk).

## Decision

1. **Browser VM per task.** A separate Firecracker micro-VM on the same self-hosted fleet (ADR-0016), launched from a browser image (headless Chromium + a small controller using the Chrome DevTools Protocol via Playwright). One VM per user task, destroyed afterwards. Never co-located in the agent box VM.
2. **Driven only through the toolhost.** The CLI in the user's box sees MCP tools: `browser_open(url)`, `browser_snapshot()` (accessibility-tree text with element refs), `browser_screenshot()`, `browser_click(ref)`, `browser_type(ref, text)`, `browser_select(ref, value)`, `browser_fill_login(item)`, `browser_fill_detail(item, field)`, `browser_close()`. The toolhost relays to the browser VM controller over boxd/vsock.
3. **Secret redaction (defence in depth):**
   - Filled values are typed by the controller after receiving them from the vault service; the toolhost never handles them.
   - Before any snapshot, screenshot, text extraction or error leaves the browser VM: password inputs and any element whose value or text contains a vault value used in this task are masked; the controller string-matches every outgoing payload against the task's secrets and blocks on a hit.
   - Screenshots mask the bounding boxes of filled elements.
   - Logs and traces record element refs, never values.
4. **Origin binding:** fills happen only when the top-level page origin exactly matches the item's saved origin, checked by the controller, not the model.
5. **Outward browser actions need approval:** submitting a form that sends, books, buys, posts or changes account settings is an `outward` action (ADR-0010), detected by the controller (form submits, payment pages, known action buttons) plus auto-review; the user approves with a deterministic YES. Read-only browsing and the login itself do not.
6. **Network:** browser VMs may reach the public internet through the host egress proxy (no VPC, no IMDS, no Rift internal hosts except the controller channel); per-task navigation history is logged for the user's use log.
7. **Sessions:** cookies from a login persist only for the task in v1. A per-user encrypted browser profile (to avoid repeated logins) is a later option, stored like vault items.
8. **Parked tasks:** a browser task that waits (user input, OTP, approval) is parked with its VM and page state; a new user message can redirect, resume or cancel it without starting over (OpenInstinct pattern). Parked VMs expire after a short timeout.
9. **No raw automation escape hatches:** the model gets only the typed tools above — no arbitrary Playwright/script execution and no clipboard read (OpenInstinct exposes both alongside its filler, which defeats redaction).
10. **Filler code:** start from OpenInstinct's CDP autofill (`agent/subagents/browser-agent/lib/autofill/native.ts`, `login.ts`, MIT — keep the notice), adapted to receive secrets from the vault service inside the browser VM.
11. **Handoff:** CAPTCHAs, OTPs and phone approvals stop the task and ask the user; a live takeover view is "Next".

## Consequences

- Positive: Rift can act on sites without APIs; secrets never reach the model; strict separation of model and secret.
- Negative: second VM type to operate; browser images need frequent Chromium patching; per-task VM start adds ~1–2 s; redaction can never be perfect, so tests and canaries are mandatory.
- Follow-ups: browser VM spike within the ADR-0016 spike; redaction test suite with canary secrets across sites.

## Validation

- Canary secrets never appear in any MCP result, model request, log or trace across a 50-site test set.
- A hostile test page cannot cause a fill on a mismatched origin or an unapproved submit.

## References

- Notion: Vault brief (Oct 2026) — "The parts that are not simple"
- Lecture: resolution ladder (API → web → browser → ask the user), accessibility tree vs screenshots, Stanford CS146S, 2026-10-09
- [Playwright](https://github.com/microsoft/playwright) (Apache-2.0) · [Firecracker](https://github.com/firecracker-microvm/firecracker)
