# ADR-0002: Run WhatsApp on a Rift-owned number via Baileys, behind a channel adapter; WhatsApp is the only chat channel in v1

- **Status:** Accepted (technical) — founders' risk sign-off pending ([Q6](../open-questions.md))
- **Date:** 2026-10-11
- **Deciders:** Adarsh, 2026-10-11. Under the SOP, risk calls go to both founders; their sign-off on the ToS risk is still open.
- **Notion record:** to be logged; amends DEC-11 (one Rift number), relates to DEC-16 (personal WhatsApp linking)
- **Related:** RIFT-2 (reply-first), RIFT-5 (Baileys hygiene), RIFT-14 (number warming), RIFT-30 (personal linking spike), RIFT-38 (groups), RIFT-47 (ban-risk check)

## Context

WhatsApp is the main daily surface (Product direction, DEC-11). Research on 2026-10-11 found:

- **Official route is closed for our use case.** Meta Terms for WhatsApp Business Platform §4.7 (current text dated 2026-09-23) prohibit "general-purpose artificial intelligence assistants" when they are "the primary (rather than incidental or ancillary) functionality". Exceptions exist only where Meta is legally required to allow them (EU/EEA, Brazil, Italy at times). Singapore (+65) and India (+91) are not exempt. OpenAI, Perplexity and Microsoft left; Poke moved to Telegram outside the EU; Zapia moved to its own app.
- **Official route also cannot do what families need.** Proactive messages after 24 h need paid templates; the Groups API caps groups at 8 participants, needs an Official Business Account, and has no interactive messages; Town's own docs say it cannot brief proactively or work in groups.
- **Unofficial route breaches the consumer terms.** WhatsApp's ToS bars "auto-messaging", "non-personal use… unless otherwise authorized" and automated access; the Help Center says unofficial clients can be temporarily or permanently banned. A ban of the shared Rift number takes every user offline.
- The previous Rift build used Baileys; Notion records ban-hygiene fixes still owed (RIFT-5).

## Decision drivers

1. Get live with real users on WhatsApp now (founder decision 2026-10-11).
2. Contain the blast radius of a ban or policy change.
3. Keep the product's core (memory, routines, approvals) independent of any one channel.
4. Reliability of proactive messages (briefs, reminders).

## Options considered

| Option | Pros | Cons |
|---|---|---|
| **A. Baileys on Rift-owned number(s) + fallback channel** | Matches product (WhatsApp-first, proactive, groups later); no per-message fees; proven by prior build | Breaches WhatsApp ToS; ban takes the number down; protocol can break without notice |
| B. Own app/PWA or Telegram as home, user's own WhatsApp only as a linked connector (Zapia model) | Lower blast radius; Telegram Bot API is official | WhatsApp stops being the daily surface; higher onboarding friction for a 45-year-old |
| C. Official Cloud API via a BSP | Official, stable | Prohibited by §4.7 for SG/IN; templates outside 24 h; no useful groups; per-message cost |

## Decision

**Option A**, with the safeguards below, for the invite-only closed beta. Adarsh accepted it technically on 2026-10-11; the founders' explicit sign-off on the WhatsApp ToS risk is tracked as Q6.

1. **Channel adapter boundary.** All channels implement one `ChannelAdapter` interface (inbound normalisation, `render(Message)`, delivery status). Nothing outside `packages/channels` imports Baileys.
2. **Gateway service.** Baileys runs in a dedicated `gateway` service. Exactly one socket owner per number (Postgres advisory-lock lease; stop-before-start deploys). Auth state is stored encrypted in Postgres, not on disk.
3. **Ban hygiene (non-negotiable):**
   - Reply-first: never initiate a chat with an identity that has not messaged Rift (RIFT-2).
   - `markOnlineOnConnect: false`; no presence heartbeats; no unsolicited welcome messages (RIFT-5).
   - Per-number outbound rate limits with jitter; proactive volume capped per user per day (notification gate).
   - Warm-up schedule for every new number before it carries users (RIFT-14, RIFT-47).
4. **One shared number for v1 (Adarsh, 2026-10-11).** The team has bought one number; it is linked to Baileys and every user's agent talks through it. No standby and no sharding yet. The data model still records `channel_identity.shard` so a second number can be added later without migration. Add a warmed standby and shards when the user count or ban risk justifies a second SIM.
5. **WhatsApp is the only chat channel in v1; no web chat (Adarsh, 2026-10-11).** The adapter boundary keeps a second channel cheap to add later (web chat or Telegram's official Bot API). What stays from day one is a way to **reach users without WhatsApp**:
   - **Google sign-in is required** for every user (ADR-0015 §6). It is the portal sign-in, and the Google account's email is how Rift contacts users if WhatsApp is lost.
   - **Ban response:** users get an email (to their Google address) and a portal banner explaining the outage and what happens next.
   - **If the one number is banned (v1, no standby):** **accepted risk: Rift is unavailable for everyone until a new number is ready** (typically days: buy, pair, warm). Schedules keep running and results queue; nothing is lost. Users then move with a user-initiated message ("message the new Rift number with code X", linked from the email and portal). A new number never messages users first — that would break reply-first and get it banned too.
   - **Revisit** (add web chat or a warmed standby) if the number is banned once, or before the beta passes ~100 users.
6. **Interactive UI degrades gracefully.** Choices render as numbered options accepting free text; buttons are an enhancement only.
7. **Groups via the Rift number (no personal linking needed).** The Rift number is itself a WhatsApp account and can be added to an existing family group as a member (RIFT-38; groups ON in v1 per the 6 Oct decisions). Reply-first in groups means:
   - Rift joins only after the person who added it confirms privately in their 1:1 chat with Rift; otherwise it leaves.
   - It never posts first into a group and never posts proactively into a group in v1; it replies only when mentioned or replied to.
   - Anything it would post is an outward action (ADR-0010): the requesting member approves it in private first.
   - Group memory holds only what the group said; members' private memory is never used in a group reply.
   - Third parties (e.g. a driver) can be reached through a group they are already in with the parents and Rift (one option for RIFT-31).
   - **Context and trust:** each participant's messages are kept as a separate transcript; a group turn runs at the **lowest trust level present** in the group (open-instinct pattern), so one member's private context or permissions never leak to others.
   - **Who answers:** the mentioning member's own box if they are a connected Rift user, otherwise the Rift-keyed model; in both cases with group-only context and no private memory (ADR-0016 §4.7).
8. **Personal WhatsApp linking (DEC-16)** — reading the user's *own* selected chats and groups and sending approved replies from their own number — uses the same gateway code but is **phase 2 (M5)**, behind a flag, after the RIFT-30 spike and explicit informed consent that names the ban risk to the user's own account.
   - **Amended by [ADR-0030](0030-read-own-whatsapp-chats.md) (2026-10-21).** This ADR's scope is the Otie-owned number. A parent's **own** account is ADR-0030: a read-only linked device (no send path at all, so no "approved replies"), groups the parent picks, a per-person choice with an ops kill switch instead of a flag, its own auth table and lease, and none of this ADR's outbox, reply-first or presence code. The ban hygiene in §3 applies to those sockets where it can (no presence, no read receipts, backoff). The "explicit informed consent" above became, on 2026-10-22 (Adarsh), no consent screen: linking is the person's own deliberate act, and the privacy notice and help name the ban risk (ADR-0030 §8, legal check Q26).

We will **not** use the WhatsApp Cloud API for the general assistant while §4.7 applies to +65/+91, and we will **not** send bulk or marketing messages from the Rift number.

## Consequences

- Positive: fastest path to live users; proactive messages and (later) groups are possible; channel can be swapped without touching the agent.
- Negative / accepted risks: a ban takes Rift offline for every user until a new number is warmed (no web-chat fallback in v1); WhatsApp protocol changes can break Baileys (v7 is still a release candidate); Rift is knowingly outside WhatsApp's terms.
- Follow-ups: ban-risk and load check before wave 1 (RIFT-47, Adarsh); legal read on §4.7 and ToS exposure (founders); monitor WhatsApp "3P Agents" beta (terms dated 2026-08-25) as a possible official route; whatsmeow (MPL-2.0, Go) sidecar as the fallback library if Baileys proves unstable.

## As built (feat/whatsapp-live, 2026-10-12)

- **Groups off for now (Adarsh, 2026-10-31).** §7 stays built and tested, behind `WA_GROUPS=1` on the gateway. Without it, Otie leaves any group it is added to (or created with), tells the person who added it in their own chat if they have messaged Otie ("I don't work in groups yet, so I've left it"), and ignores group messages: nothing stored, read or answered.

- **Driver.** `WA_DRIVER=baileys` runs Baileys 7.0.0-rc14 in the gateway (`packages/channels/src/whatsapp`, wired in `apps/gateway/src/adapters.ts`). `sim`, the local simulator, stays the default. libsignal (GPL-3.0) is a runtime dependency only, under ADR-0020.
- **Auth store.** Creds and every Signal key go in `app.wa_auth`, one row per key per shard (migrations 0032/0033). Each value is an `@rift/crypto` envelope bound to its shard and key (ADR-0007): KMS via `WA_AUTH_KMS_KEY_ID`, or `WA_AUTH_DEV_KEY` locally, refused in production. The table has forced RLS, no policies and no table grants; access is only through the `SECURITY DEFINER` `app_private.gw_wa_auth_*` functions.
- **Pairing.** The gateway never pairs by itself and opens no socket until a pairing has finished. It polls the store, so a running gateway picks up a new pairing within seconds.
  - `pnpm --filter @rift/gateway wa:pair -- --qr` prints the QR in the terminal (MIT `qrcode`). `-- --code +<number>` prints the 8-character code instead.
  - Both handle the 515 restart, save the creds and exit.
  - `wa:unpair` logs the device out and clears the store.
  - "Paired" means `creds.account` is set. `registered` is not used: QR linking never sets it, and pairing-code linking sets it before linking has finished.
- **Allowlist mode** (for a developer's own number):
  - `WA_ALLOWED_SENDERS` (E.164) and optional `WA_ALLOWED_GROUPS`. The gateway refuses to start with `baileys` unless the allowlist is set or `WA_OPEN=1` is given.
  - The adapter drops these before normalising further, caching media, calling the gateway or sending any receipt: senders not listed, unmapped LIDs, groups not listed, and in listed groups any sender not listed.
  - Outbound targets must also be listed, on top of reply-first.
- **Always on:**
  - `fromMe`, `append` (history and offline backlog) and anything older than the socket's connect time are dropped.
  - `markOnlineOnConnect: false`, no history sync. Protocol delivery acks still happen.
  - Baileys logs pass on only the text of warnings and errors.
- **Dedicated number** (Adarsh, 2026-10-12: Rift has its own number, so `WA_OPEN=1`):
  - Blue ticks only on messages Rift answers; no read receipts in allowlist mode (`sendReadReceipts` follows `WA_OPEN=1` and gates `markRead` in the adapter).
  - **Read → pause → typing → reply** (feat/wa-presence-pacing, 2026-10-12). The gateway (`apps/gateway/src/presence.ts`) paces both, per chat, on timers, so the inbound queue never waits:
    - A message that starts a turn (private, or a group message addressed to Rift) is marked read after 0.8–1.5 s, then "typing…" (`composing`) starts 0.5–1 s later. It is refreshed every 8 s until the outbox sends the reply to that chat, and after 2 min with no reply Rift sends `paused`.
    - The reply is never delayed. If it is ready before the paced read, the read goes out immediately before it. A reaction or a failed send ends "typing…" with `paused`, since no message clears it.
    - Messages answered without a turn (setup script, link code, group yes/no, `page`) are read just before their reply, with no "typing…".
    - Ignored messages (unaddressed group messages, the setup script over its daily cap, duplicates, reactions, edits, deletes, allowlist drops) get no read receipt.
    - The pauses are chosen for feel; nobody publishes a read delay. WAHA's anti-blocking guide documents the same order (seen → typing → send) and warns against fixed times. Meta documents a 25 s typing expiry for the Cloud API; the WhatsApp Web expiry is unpublished, and OpenClaw refreshes every 6 s.
    - `ChannelAdapter` gained `markRead(target, ids)` and `typing(target, "composing" | "paused")`. Baileys builds read keys from its recent-message cache (rebuilt for private chats, skipped for uncached group messages). The simulator implements both too.
  - Group membership: `groups.upsert` (created with Rift) and `group-participants.update` (add/remove) map to `MembershipEvent`. LIDs resolve through Baileys' mapping, and Rift's own LID resolves to its number. Current members come from `groupMetadata`, except when Rift itself was removed. In allowlist mode only listed groups are reported.
  - `leaveGroup` is wired, so the §7 confirm-or-leave flow runs on real WhatsApp.
- **Reactions, edits and deletes** (feat/wa-reactions-edits, 2026-10-12):
  - All three arrive on the `messages.upsert` stream; `InboundEvent` carries them as `reaction` or `revision`. Nothing new is subscribed (`messages.update` and `messages.reaction` are not used, so nothing is applied twice).
  - **Inbound reaction:** private chats only, and a turn only when it reacts to one of Rift's messages. It is stored as its own row (`messages.reaction`), with text `[reacted 👍]` and the reacted message as the quote. It must be exactly one emoji. Removals and group reactions are dropped. A reaction never answers the group yes/no, redeems a link code or triggers the setup script, and it is never approval for an ask-first action (ADR-0010; the prompt rule is the only guard until approvals exist in code).
  - **Rift's reaction:** `react_to_message` (`message.self`, chats only, not routines) writes an outbox row `{text: "", reaction: {emoji, messageId}}`, so the reply-first gate, pacer and idempotency apply. Baileys sends `{react: {text, key}}` with the key from the recent-message cache. In a private chat it rebuilds the key; in a group it fails the outbox row instead. The sent reaction is stored as `[reacted 👍]` on the reacted message.
  - **Edits** (`protocolMessage` `MESSAGE_EDIT`, top-level or inside `editedMessage`): author only, through `gw_edit_inbound`. A message no turn has taken is updated in place. An answered message keeps its original text, and the new text is stored as a separate row (`revision_of`) that starts a turn. A group edit is addressed only if the edit itself mentions Rift.
  - **Deletes for everyone** (`REVOKE`): `gw_redact_inbound` wipes the text and media of the message and of its edited copies, and sets `deleted_at`. It is not gated on verification or group state, it honours admin deletes in groups, and it is let through from the offline backlog. The prompt shows `[deleted]`, and deleted messages never start a turn.
  - **Simulator:** additive protocol events `reaction`, `edited` and `deleted`, plus the command `react` (still version 1). They are not queued while the bot is offline.
- **Disconnects.** Ordinary closes reconnect with exponential backoff (1 s doubling to 60 s, less up to 20% jitter). The attempt counter resets only after a connection has stayed open for 60 s (`STABLE_CONNECTION_MS`). Before this, it reset on every `open`, so a link that opened and dropped again (408/428) retried about once a second; the live log showed about 30 reconnects. 401, 403 and 440 halt the gateway (see below).
- **Hardening** (feat/wa-hardening-2, 2026-10-17):
  - **Single-owner lease (§2).** It is `pg_try_advisory_lock(WA_LEASE_KEY, shard)` held on a dedicated `pg.Client` with TCP keepalive (`apps/gateway/src/whatsapp/lease.ts`). `WA_LEASE_KEY` is `0x52494654`, "RIFT". It is a session lock, so it needs a direct or session-mode pooled connection, never a transaction-mode pooler.
    - The gateway takes it in this order: paired check, lease, then the creds are read again under the lease. If the number is no longer paired by then, it gives the lease back.
    - An unpaired gateway never holds the lease, so `wa:pair` can take it. A second gateway logs that it is standing by, polls every 5 s, and takes over when the holder's session ends.
    - The holder runs a heartbeat every 10 s that checks `pg_locks`. A failed heartbeat, or an `error`/`end` on the lock connection, counts as losing the lease. The gateway then fences the auth store in-process (auth writes go through the pool, not the lock connection), closes the socket without flushing creds, and exits 1.
    - Remaining window: between the lock connection dying and the gateway noticing (immediately for a terminated backend; up to heartbeat + query timeout, about 20 s, for a silent network drop), the old process can still write keys. Stop-before-start deploys stay the rule.
    - `wa:pair`, `wa:unpair` and `wa:resume` take the lease first and exit at once if it is held. This replaces the `lock/pairing` row that `wa:pair` used to write; the gateway still never pairs by itself.
  - **Outbox drain only while connected.** `ChannelAdapter.isConnected()` is optional: Baileys reports its `open` state, the simulator whether it is logged in, the live adapter false while unpaired, halted or standing by. The gateway claims outbox rows only while it is true, so rows stay `queued` through a reconnect or on a standby. Before this they were finished `failed`. If the link drops mid-batch, the failed row and the rest of the batch go back to `queued`.
  - **A claim is a 5-minute lease** (OT-005, migration 0120). Only the drain loop moved a `sending` row on, so a crash, an OOM kill or a shutdown mid-batch left it `sending` for good, and approval cards, reminders and notices never arrived. `gw_claim_outbox` now first takes this shard's rows still `sending` 5 minutes after their claim (`updated_at`, which the `outbox_touch` trigger sets on every update) and puts them back to `queued` with `stale_sending`, or finishes them `failed` with `stale_sending` once they have been claimed 3 times (`attempts`; a batch put back to `queued` after a dropped link takes its attempt back in `gw_finish_outbox`), so a message that kills the gateway can't loop. The migration finishes rows already stuck `sending` for over an hour `failed` with `stale_sending`, so the deploy doesn't send an old backlog. A handed-back row then goes through the opt-out step and the send gate like any other. A paced batch of 10 takes well under a minute, so a live claim isn't taken back. Duplicates: in one process, `OutboundGate` remembers each idempotency key's send (`RecentSenders` does not dedupe), so a row sent but taken back resolves to the first send; across a restart a row sent on the wire whose `finishOutbox` never ran is sent again. That duplicate is accepted over a lost message; one gateway per shard (the lease above) means two processes never send the same row at once.
  - **Halt on 401/403/440.** The gateway stores a halt marker (`rift/halt`, encrypted like the auth state, holding the status, code and time), logs one `HALTED` line saying what to do, closes the socket and gives the lease back.
    - While the marker is there no gateway connects, even after a restart, so nothing keeps knocking on WhatsApp.
    - `wa:pair` and `wa:unpair` clear it with the rest of the store. `wa:resume` clears only the marker, for 440/403 once a human has checked why it happened. A waiting gateway connects again by itself.
  - **Presence gate.** `typing()` and `markRead()` used to bypass reply-first. Baileys and the simulator now check the same `canMessage` as sends (reply-first, plus the allowlist in allowlist mode) through `PresenceGate`. An allowed chat is remembered for 10 min; a refusal is not remembered. It does not go through the pacer.
  - **One "has messaged Otie" rule** (fix/run2-findings, migration 0083). `gw_has_messaged` decides: an inbound message from the number, or a number verified by the link message the person sent themselves (every path that sets `channel_identities.verified_at` consumes a link code sent from that number). The link message is never stored, because it carries the one-time code. Family Week's "can this member be asked in their own chat" (`week_member_reachable`) used to require a stored inbound row, so a parent who had just linked could not be asked until they wrote a second time (live run 2). It now uses `gw_has_messaged` on the member's own verified number. Rows Otie writes itself never count: outbound messages, and the `[connected: …]` note, which has no sender number.
  - **Setup in groups matches the private chat** (fix/run2-findings). Suppose a member is still setting up (`users.status = 'onboarding'`) and has no connected plan of their own. When they mention Otie in a family group, they get the setup script's one "finish setting up" line, quoted to their message and counted against the same daily cap, instead of a model turn on another parent's shared plan. Their message is marked answered (`addressed_to_rift` cleared), so the next member's turn in that group doesn't pick it up. Two kinds of member still get group turns as before: one who has finished setting up, including a child on a parent's shared plan, and one who is setting up on a plan of their own. Nothing else from the script is said in a group. A reaction from someone still setting up starts no turn, in a group or their own chat, and gets no reply.
  - **`/health`** is served on `127.0.0.1:${WA_HEALTH_PORT:-4600}`. It returns `driver`, `connected`, `paired`, `leaseHeld`, `halted`, `lastInboundAt`, `lastOutboundAt`, `reconnects`, `decryptFailures`, `transactionFailures` and `sentToday`: states, times and counts only.
    - Problems are counted through the quiet Baileys logger's `onProblem`.
    - `paired`, `leaseHeld` and `halted` are `null` for the simulator.
    - A port already in use is logged and does not stop the gateway.
  - **Daily send cap** (`apps/gateway/src/send-cap.ts`). Sends are counted per number per UTC day, in memory.
    - At 80% of the soft cap (500) the log warns.
    - Above the soft cap, proactive outbox rows (`outbox_messages.proactive`, set by routines and reminders) are finished `failed` with `daily_cap`. Replies still go.
    - At the hard ceiling (1,000) every send is blocked, with a loud log, until 00:00 UTC.
    - These are Rift's own conservative numbers. WhatsApp publishes no limit for linked devices.
  - **History sync stays off** (`syncFullHistory: false`, `shouldSyncHistoryMessage: () => false`). LID↔PN mappings still arrive without it (Baileys 7.0.0-rc14, `lib/`):
    - message alt JIDs (`participantAlt`/`remoteJidAlt`, from the stanza's `senderAlt`), stored in `Socket/messages-recv.js`;
    - `LID_MIGRATION_MAPPING_SYNC` protocol messages, handled in `Utils/process-message.js`;
    - `NotificationLinkedProfilesUpdates` notifications (`Socket/messages-recv.js`);
    - `lid-mapping.update` events from app-state sync (`Socket/chats.js`, `Utils/sync-action-utils.js`);
    - USync lookups for unknown PNs (`Signal/lid-mapping.js` `getLIDsForPNs`; `Socket/messages-send.js`);
    - Rift's own LID at login (`Socket/socket.js`).

    History sync would add only the mappings in its payload (`Utils/process-message.js`, `HISTORY_SYNC_NOTIFICATION`), along with the chat backlog Rift must not process.
  - **"transaction failed, rolling back"** is Baileys logging an error thrown inside `keys.transaction` (`Utils/auth-utils.js`, `addTransactionCapability`), such as a decrypt failure or a dropped connection while handling a message (`Socket/messages-recv.js`). It is not a `PgAuthStore` fault. `makeCacheableSignalKeyStore` and the per-key transaction mutex already serialise writes. The log line carries a fixed cause and `/health` counts it.
- **STOP and START** (fix/ot-002-stop-honoured, 2026-11-10; OT-002). `ReplyFirstFacts.optedOut` was always `false`, so STOP was never honoured. Now:
  - **What counts.** A short private message that is clearly an opt-out (`apps/gateway/src/opt-out.ts`): "STOP", "stop", "unsubscribe", "block me", "opt out", "stop messaging me", "don't message me", and a few Hindi/Hinglish forms ("band karo", "message mat karo", "बंद करो"). "stop summaries" stays the summary shortcut. Bare words that also answer a question ("block", "cancel", "mat bhejo", "बंद") don't count: "Should I block 4–5pm?" → "block" must reach the turn. Opting back in: "START", "unstop", "resume", "opt in", "शुरू करो", counted only while opted out (from anyone else, "start" goes to Otie as usual). A forwarded message never counts: only the person's own words change their consent. Code decides, never the model.
  - **Stored** as `channel_identities.opted_out_at` (migration 0119), changed only by the gateway (`gw_set_opted_out`), read with `gw_opt_state`. A stranger has no identity: their STOP gets no reply and nothing is stored (Otie never writes to them first anyway).
  - **STOP** is answered once ("I won't send you reminders, alerts, summaries or anything else. Send START any time…") and starts no turn. **START** clears it and is confirmed once. While opted out, any other message is not stored and starts no turn; the first one each UTC day gets a short "send START" reminder, the rest nothing. Reactions and edits get nothing (an edit is not stored and starts no turn; a delete still redacts). A redelivered STOP or START is recognised by message id and ignored; durably, `opted_out_at` is the STOP's own send time and a START sent before it (a stale redelivery, even after a restart) changes nothing. If an opted-out person adds Otie to a group (groups on), Otie leaves without asking them.
  - **Enforced where everything leaves.** `gw_claim_outbox` finishes every due row for an opted-out number's private chat `blocked` with `opted_out` before claiming, proactive or not (many system functions queue notices to other people without `proactive`), and START does the same to rows that fell due while the gateway could not claim, so nothing is held to send later. The send gate (`replyFirstGate`) also refuses an opted-out number, which covers direct sends and presence; the only exception is the gateway's own fixed STOP/START/reminder answer, recognised by its idempotency key while it is being sent (`RecentSenders.optReply`; `canMessage` now gets the message's key). `OutboundGate` asks the gate again after a pacer wait, so a row claimed just before STOP that is still waiting for its slot is not sent. STOP, START and opted-out senders never wake a box (`mayNeedBox`, the wake callback). Group chats are not covered: a group reply goes to the group, and only after a mention.
  - **Known limit.** Like every inbound message, a STOP or START sent while the socket is reconnecting arrives in a non-`notify` backlog that the Baileys adapter drops (`preFilter`, older than the socket), so it gets no answer and changes nothing; the person has to send it again. Letting opt keywords through the backlog filter is a follow-up. Also accepted: rows already claimed (`sending`) when STOP lands are refused by the gate and finished `blocked`, but if START also lands before the drain reaches one (seconds, one paced batch), that row is sent; the person has just opted back in. And an ordering gap: START clears the STOP time, so if one connection delivers a STOP after a START the person sent later (the two reordered), the STOP wins and they stay opted out until they send START again. That direction only drops messages, never sends one; fixing it needs a separate `consent_changed_at` kept for both directions (review bot on #78). A START with the same send time as the STOP in force (WhatsApp times are whole seconds) counts as stale, so STOP then START inside one second leaves the person opted out until they send START again.
- **Not yet built:**
  - Number warm-up.
- **Developer guide:** [whatsapp-live.md](../engineering/whatsapp-live.md).

## Validation

- Weekly: session disconnects, send failures, block/report signals per number.
- Revisit if: a number is banned twice in 30 days; Meta opens 3P Agents or §4.7 carve-outs to SG/IN; beta exceeds ~300 users.

## References

- [platform-constraints.md §2–3](../research/platform-constraints.md)
- [oss-landscape.md §0, §2.1](../research/oss-landscape.md)
- [competitors.md](../research/competitors.md) (Town, Poke, Zapia, Pally)
- [Baileys](https://github.com/WhiskeySockets/Baileys) (MIT) · OpenClaw `extensions/whatsapp` (MIT) for reconnect/pairing patterns
