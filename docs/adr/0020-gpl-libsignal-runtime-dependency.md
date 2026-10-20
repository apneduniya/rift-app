# ADR-0020: Accept GPL-3.0 libsignal as an unmodified runtime dependency of the WhatsApp gateway

- **Status:** Accepted — Adarsh, 2026-10-12 (founders informed: it is a licence risk)
- **Date:** 2026-10-12
- **Deciders:** Adarsh
- **Related:** ADR-0002 (Baileys), ADR-0003 (licence rule), PR #12 (Baileys adapter)

## Context

ADR-0003 and AGENTS.md allow MIT/Apache-2.0/BSD/ISC/PostgreSQL/MPL-2.0 code to be copied or depended on without review, and never copy GPL code. Building the WhatsApp adapter (PR #12) found that Baileys (MIT) depends at runtime on `libsignal` 6.x from WhiskeySockets/libsignal-node, which is **GPL-3.0** (verified from its LICENSE file, 2026-10-12). The fallback named in ADR-0002, whatsmeow (MPL-2.0, Go), depends on `go.mau.fi/libsignal`, also **GPL-3.0** (verified from the module's LICENSE). Every maintained WhatsApp-Web client uses a GPL Signal-protocol port, so there is no permissive alternative short of writing our own Signal protocol implementation. Baileys also auto-installs `sharp`, which bundles LGPL-3.0 `libvips` (dynamically linked).

## Decision

1. Allow `libsignal` (GPL-3.0) **only as an unmodified npm dependency of `packages/channels`, loaded only by the `gateway` service**. No GPL code is copied, vendored or modified in our repository.
2. The gateway runs on our servers only. Rift does **not distribute** the gateway, its container image or any binary containing libsignal to anyone outside the company (no on-premise, desktop or mobile builds of it). GPL-3.0 obligations attach to distribution; network use does not trigger them (GPL-3.0 is not AGPL).
3. Keep the boundary: nothing outside `packages/channels` imports Baileys (lint rule, ADR-0002 §1), and the gateway talks to the rest of Rift only over the database/outbox and HTTP, so no other service links libsignal.
4. `sharp`/`libvips` (LGPL-3.0, dynamically linked, unmodified) is acceptable on the same terms.
5. CI gets a licence check that fails on any new GPL/AGPL/LGPL/SSPL/BSL dependency outside an explicit allowlist containing exactly these two.
   - **As built (2026-10-12):** `scripts/check-licences.mjs`, run by `pnpm check:licences` (part of `pnpm check` and the CI `check` job). It reads pnpm's own licence listing (`pnpm licenses list --json`, no extra tool) and fails on GPL/AGPL/LGPL, SSPL, BUSL/BSL-1.1, Elastic and Commons Clause licences. The allowlist is `libsignal` and `sharp` / `@img/sharp-*` (the platform-specific libvips packages). Changing the allowlist needs an amendment to this ADR. Fonts are not npm dependencies and the gate never sees them: font licences (SIL OFL 1.1, self-hosted through `next/font`) are governed by [ADR-0028](0028-open-font-licence-for-self-hosted-fonts.md) and the font list in conventions §7.

## Consequences

- Positive: WhatsApp stays on the maintained library the decision in ADR-0002 assumed; no rewrite of the Signal protocol.
- Negative: a licence exception to track. If Rift ever ships the gateway outside the company, or switches to AGPL code, this must be revisited with counsel.
- Alternatives rejected: whatsmeow (same GPL dependency, plus a Go sidecar); writing a Signal-protocol implementation (cost and security risk); the official Cloud API (barred for our use, ADR-0002).

## References

- WhiskeySockets/libsignal-node LICENSE (GPL-3.0); go.mau.fi/libsignal v0.2.2 LICENSE (GPL-3.0)
- [Baileys](https://github.com/WhiskeySockets/Baileys) (MIT)
