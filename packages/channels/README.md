# @rift/channels

Channel layer (ADR-0002). Nothing outside this package imports a channel library (Baileys).

- `ChannelAdapter`, `InboundEvent`, `OutboundMessage`: the normalised contract the worker uses.
- `renderWhatsApp` / `parseChoiceReply`: choices as a numbered list that works on every WhatsApp client; answers read as digits, "all" or "none", and nothing else is guessed.
- `mayMessage` / `mayPostInGroup`: the reply-first rule. Rift never messages an identity that hasn't messaged it, never after STOP, and in groups only replies to a mention after the person who added Rift confirms privately.
- `OutboundPacer`: per-number token bucket with jitter, so bursts like the 7:00 briefs are spread out. `withinProactiveCap` sets the per-user daily limit.
- `toE164` / `jidToE164`: phone numbers parsed with libphonenumber, defaulting to Singapore (or India), never assuming US.

## WhatsApp adapter (`src/whatsapp/`, Baileys 7.0.0-rc14, MIT)

Only this package imports Baileys. The version is pinned exactly because v7 is still a release candidate.

- `createAuthState(store)`: a Baileys `AuthenticationState` over an injected `KeyValueStore` (`get`, `set`, `delete` of strings). The gateway backs the store with an encrypted Postgres table and holds the single-owner lease (ADR-0002 §2). Values are serialised with `BufferJSON` and keyed `creds` and `keys/<type>/<id>`. Every signal key type is stored generically, so the v7 `lid-mapping`, `device-list` and `tctoken` keys need no special handling. `InMemoryKeyValueStore` is for tests.
- `normalizeWAMessage(msg, ctx)`: Baileys `WAMessage` → `InboundEvent | null`. Returns null for Rift's own messages, status/broadcast/newsletter traffic, system stubs, protocol messages (edits and deletes), reactions, poll votes, and anything with neither text nor media. It reads text from the conversation, extended text and captions. Media (image, audio and voice notes, video, document, sticker) becomes an opaque handle, and nothing is downloaded here. It also sets the forwarded flag, the reply id and, in groups, `groupId` and `addressedToRift`: true when Rift's PN or LID is in `mentionedJid`, or when the message quotes a Rift message. Direct messages are always `addressedToRift: true`.
- **LID senders.** A `…@lid` sender is resolved in this order:
  1. the PN that WhatsApp sends alongside (`key.remoteJidAlt` for direct messages, `key.participantAlt` in groups);
  2. the injected `resolveLid` callback (by default, Baileys' `signalRepository.lidMapping.getPNForLID`);
  3. otherwise `from` is the LID with `fromKind: "lid"`, and the gateway must treat the sender as unknown.

  Nothing ever messages an unresolved LID first.

- `BaileysAdapter implements ChannelAdapter`.
  - **Ban hygiene (ADR-0002 §3):** `markOnlineOnConnect: false` (Baileys then sends `unavailable` presence), `syncFullHistory: false`, `shouldSyncHistoryMessage: () => false`, `generateHighQualityLinkPreview: false`, and no presence or read receipt of its own accord. `typing(target, "composing" | "paused")` and `markRead(target, ids)` are called by the gateway, which paces them; `markRead` sends nothing unless `sendReadReceipts` is set.
  - **`send()`:** goes through `OutboundGate` (`src/outbound.ts`, shared with the simulator adapter). It checks the gateway's `canMessage` gate (throws `ReplyFirstViolation`), waits `pacer.reserve()` ms, renders with `renderWhatsApp`, then sends. An in-memory, bounded idempotency map (key → in-flight or finished send) dedupes concurrent and repeated sends. Durable idempotency belongs to the outbox.
  - **Inbound:** only `messages.upsert` events of type `notify` are processed, one at a time, in order.
  - **Disconnects:** reconnects with exponential backoff and jitter. A restart (515) after pairing reconnects at once. `loggedOut` (401), `connectionReplaced` (440, another owner holds the number) and `forbidden` (403, possible ban) emit a terminal state and stop; re-pairing or investigation is a runbook step. `stop()` calls `end`, never `logout`, which would unlink the device.
  - **Pairing:** `requestPairingCode("+65…")` uses the pairing-code flow for headless servers. It waits until the socket asks to pair (the first `qr` in `connection.update`), then sends digits only.
  - **Media:** `downloadMedia(handle)` (on `ChannelAdapter`) downloads a cached inbound message's media for the gateway's media step (ADR-0014 as built). `MediaRef` also carries the sender's `bytes`, `seconds`, `pages` and `fileName`, so limits are checked before downloading.
  - **Testing and version:** `makeSocket` is a test seam. The gateway should pass `version` from `fetchLatestBaileysVersion()`.

## Simulator adapter (`src/simulator/`, dev and test only)

`SimulatorAdapter implements ChannelAdapter` against the local WhatsApp simulator (`apps/wa-sim`, protocol in [`apps/wa-sim/PROTOCOL.md`](../../apps/wa-sim/PROTOCOL.md)). Its job is to let everything above the Baileys socket run without phones.

- **Same contract as `BaileysAdapter`:** `channel: "whatsapp"`, E.164 `from` (the simulator's `+999…` numbers, which pass through unchanged because libphonenumber rejects that unassigned code), `groupId`, `addressedToRift` (1:1, or an @-mention or quote of Rift in groups), `forwarded`, `replyToMessageId`, and media handles (`sim-media:<id>`) with `downloadMedia(handle)`. See `normalizeSimMessage`.
- **Same send rules:** the shared `OutboundGate`, so the injected `canMessage`, `OutboundPacer`, idempotency and `renderWhatsApp` behave exactly as on real WhatsApp.
- **Connection states:** `connecting` → `open`, `reconnecting` with backoff, `stopped`, and terminal `unauthorized`, `replaced` and `version_mismatch`. `ready()` resolves on login.
- **Extras:** `setPresence` (Rift is never shown online unless called), `sendTyping`, `markRead(target, ids)` (only with `sendReadReceipts`), `leaveGroup`, and the `onMembership` and `onReceipt` callbacks.

## Demo bot (`src/demo-bot.ts`)

`DemoBot` is the dev bot that exercises the channel layer: `menu` → numbered choices → "Saved: …", `probe` → reply-first must block a stranger, media download acknowledgement, and in groups a reply only when addressed. It is used by:

- `pnpm --filter @rift/channels live`: real WhatsApp, see [LIVE-TEST.md](./LIVE-TEST.md).
- `pnpm --filter @rift/channels sim-bot`: the simulator (`WA_SIM_URL`, default `ws://localhost:4800/bot`), see [`apps/wa-sim/README.md`](../../apps/wa-sim/README.md).

### Baileys v7 facts relied on

- Auth state shape (`AuthenticationState`, `SignalDataTypeMap` incl. `lid-mapping`, `device-list`, `tctoken`): rc14 `lib/Types/Auth.d.ts`. The reference implementation and the `AppStateSyncKeyData.fromObject` rehydration come from rc14 `lib/Utils/use-multi-file-auth-state.js`. `BufferJSON` comes from rc14 `lib/Utils/generics.js`.
- LIDs, `remoteJidAlt` / `participantAlt`, and `lidMapping.getPNForLID`, which only knows pairs Baileys has already seen: [baileys.wiki/migration/v7](https://baileys.wiki/migration/v7.md), plus rc14 `lib/Utils/decode-wa-message.js` (`extractAddressingContext`) and `lib/Signal/lid-mapping.d.ts`.
- Socket options (`markOnlineOnConnect`, `syncFullHistory`, `shouldSyncHistoryMessage`, `generateHighQualityLinkPreview`): rc14 `lib/Types/Socket.d.ts`. Presence on connect: `lib/Socket/chats.js`. Read receipts are sent only through `readMessages`: `lib/Socket/messages-send.js`.
- `DisconnectReason` codes: rc14 `lib/Types/index.d.ts`. The pairing code needs digits only: the [Baileys README](https://github.com/WhiskeySockets/Baileys#starting-socket-with-pairing-code) and `lib/Socket/socket.js` (`requestPairingCode`).
- `makeCacheableSignalKeyStore` (wrapped around the stored keys) and `fetchLatestBaileysVersion`: the [Baileys README](https://github.com/WhiskeySockets/Baileys) and `lib/Utils/auth-utils.d.ts`.

### Licence note (needs a decision)

Baileys is MIT, but its runtime dependency `libsignal` (WhiskeySockets/libsignal-node) is **GPL-3.0**. Baileys also pulls in `sharp` as an auto-installed peer, which bundles LGPL-3.0 `libvips`. Neither licence is on the conventions §7 allowlist, so keeping them needs an ADR. Nothing from them is copied into this repo.
