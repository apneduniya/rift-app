# Testing with real WhatsApp

> Status: **Draft** · 2026-10-17 · Owner: Adarsh · How to run the local stack on a real WhatsApp number instead of the simulator (ADR-0002 as built).

The gateway talks to WhatsApp through Baileys when `WA_DRIVER=baileys`. Everything after the gateway (setup script, link codes, turns, the outbox, reply-first) works the same as with the simulator.

## A dedicated Rift number (the default from 2026-10-12)

Rift has its own number (Adarsh, 2026-10-12), so run it open:

```bash
export WA_DRIVER=baileys
export WA_OPEN=1                       # anyone may message Rift
export RIFT_WHATSAPP_NUMBER=+99900000000   # the dedicated number (the real one only in .dev/env.sh)
```

In open mode Rift behaves like a normal contact:

- **Read, then typing, then the reply.** For a message it answers with a turn, Rift shows blue ticks after about a second, starts "typing…" about half a second to a second later, keeps it up (refreshed every 8 s) until the reply arrives, and clears it after 2 minutes if no reply comes. A fast reply never waits: the blue ticks are then sent just before it. Messages answered without a turn (the setup script, the link code, the group yes/no) get blue ticks just before the reply and no "typing…". Messages Rift ignores, such as group chatter that doesn't mention it, stay unread. Timings are in `apps/gateway/src/presence.ts`.
- **Groups:** when someone adds Rift to a group, the group flow from ADR-0002 §7 runs. Rift privately asks the person who added it, and leaves if they say no or have never messaged Rift. In a confirmed group it answers only @mentions.

Two rules still apply to everyone:

- **Reply-first** (ADR-0002/0015): Rift never messages a number that hasn't messaged it.
- **No backlog:** history and anything older than the connection are never processed.

The rest of this page is for testing on a **personal** number, where the allowlist is required.

## The risk of using your own number

During testing, Rift's number is usually the developer's **own personal WhatsApp**, linked as a companion device the way WhatsApp Web is. Know what that means:

- **Every message an allowlisted contact sends you goes to Rift**: it is stored, sent to the model and answered from your number. Allowlist only people who know they are talking to a test bot, and only groups where every member knows it.
- **WhatsApp may restrict or ban accounts that use unofficial clients** (ADR-0002). A ban hits your personal account. Use a spare number if you can.
- WhatsApp still sends its normal delivery acknowledgements (grey ticks) for every message the linked device receives. This happens inside the protocol and Rift can't turn it off. In allowlist mode Rift never sends read receipts (blue ticks), but it does show "typing…" while it answers an allowlisted contact. It never marks itself online (`markOnlineOnConnect: false`). Baileys itself sends a name-only `presence` stanza when its stored push name changes. That is upstream behaviour, and its visible effect is unverified.
- Baileys decrypts **every** incoming message, from anyone, before Rift's filter sees it. Its Signal session and sender-key state in `app.wa_auth` is therefore updated even for contacts who are not allowlisted. Nothing about those messages is stored in Rift's message tables, and nothing is answered.
- Messages you send from your own phone (`fromMe`) are always ignored, so test from a **second phone** whose number is on the allowlist.

## Safety rails (always on)

- **Allowlist mode.** `WA_ALLOWED_SENDERS` (comma-separated E.164 numbers) is required. Without it the gateway refuses to start, and the log says why. Only `WA_OPEN=1`, which is meant for a dedicated Rift number, lets anyone in.
- **What gets dropped.** The Baileys adapter drops all of the following before anything else happens: no database write, no setup-script reply, no media cache, no receipt.
  - messages from senders not on the list, including senders WhatsApp identifies only by an unmapped LID;
  - group messages, unless the group id is in `WA_ALLOWED_GROUPS` **and** the sender is on `WA_ALLOWED_SENDERS`;
  - your own messages;
  - history and offline-backlog messages (`append`), and anything older than the moment the socket connected.

  The log shows the reason only (`sender_not_allowed`, `group_not_allowed`, `unmapped_lid`, `from_me`, `stale`), never the sender or the text.
- **Outbound.** Sends still pass the reply-first gate (ADR-0002 §3, ADR-0015), and in allowlist mode the target must also be on the allowlist.
- **Groups are off unless `WA_GROUPS=1`** (ADR-0002, as built 2026-10-31): Otie leaves any group it is added to and ignores group messages. With it on, the rest of this section applies.
- **Groups.** Membership events are reported only for groups in `WA_ALLOWED_GROUPS`, so Rift never confirms or leaves your other groups.
- **Encrypted session.** Credentials and Signal keys live in Postgres (`app.wa_auth`), each value envelope-encrypted with `@rift/crypto` (ADR-0007). Locally the key is `WA_AUTH_DEV_KEY`; staging and production use `WA_AUTH_KMS_KEY_ID`. Nothing is written to disk, and creds, keys and message bodies are never logged.

## Set up

1. Run `pnpm dev:up` once with the simulator, so that `.dev/env.sh` exists. It also adds `WA_AUTH_DEV_KEY`.
2. Edit `.dev/env.sh` (gitignored; never commit real numbers):

   ```bash
   export WA_DRIVER=baileys
   export WA_ALLOWED_SENDERS=+99912345678            # the second phone you will test from
   # export WA_ALLOWED_GROUPS=120363000000000001@g.us  # optional
   export RIFT_WHATSAPP_NUMBER=+99900000000          # the linked number, shown by the portal
   ```

3. Run `pnpm dev:down && pnpm dev:up`. The simulator is not started, and the gateway logs `whatsapp: not paired yet` and waits without opening a connection.

## Pair (once)

Pair from another terminal. The running gateway picks up the pairing within about 5 seconds.

```bash
source .dev/env.sh

# QR: scan with WhatsApp > Settings > Linked devices > Link a device
pnpm --filter @rift/gateway wa:pair -- --qr

# or pairing code: WhatsApp > Linked devices > Link a device > Link with phone number instead
pnpm --filter @rift/gateway wa:pair -- --code +99900000000   # the number being linked
```

`wa:pair` refuses if the number is already paired, or if a connected gateway holds the number's lease. A gateway that is waiting to be paired doesn't hold it. It handles the restart WhatsApp requests right after linking (code 515), saves the encrypted credentials, and exits. It gives up after 5 minutes or on Ctrl-C, and keeps nothing.

## Chat

From the allowlisted phone, message the linked number. Then follow the same flow as the simulator:

1. Rift answers with the setup script.
2. Sign up at http://localhost:3000/start.
3. Send the `Hi Rift! My code is …` message from that phone.

The portal shows `RIFT_WHATSAPP_NUMBER`, so set it to the linked number, or type the number yourself.

### Reactions, edits and deletes

Worth trying on a real phone, because the simulator only fakes them:

- **React** (long-press a Rift message, 👍). It reaches Rift as `[reacted 👍]` on that message. A bare reaction usually gets no reply; 👍 to "Shall I set it?" counts as yes, but never as approval for anything that needs the user's OK. Reactions to your own messages and reactions in groups don't start a turn (group reactions aren't stored at all), and removing a reaction does nothing.
- **Say "thanks"**: Rift may react with 👍 or ❤️ instead of replying. Its reaction goes through the outbox, reply-first and pacing like any send. It needs the reacted message's key: in a group, Rift only reacts while the message is in its in-memory cache (lost on restart); in a private chat it rebuilds the key.
- **Edit** a message (long-press > Edit). Before Rift has picked it up, the stored text is just replaced. After Rift has answered it, the new text arrives as `[edited: "…"]` against the original, and Rift acts on the correction.
- **Delete for everyone**. Rift's stored copy is wiped (text and media, plus any edited copy), and the prompt shows `[deleted]`. Deletes are applied even when they come from the offline backlog, and even after Rift has left the group.

## One gateway per number (the lease)

Only one process may hold a number's socket at a time. That process holds a Postgres advisory lock for the shard (ADR-0002 §2, as built):

- A gateway takes the lease only once the number is paired. If another gateway already holds it, the log says `shard 0 is held by another gateway or by wa:pair/wa:unpair; standing by`. That gateway waits, sends nothing, and takes over within about 5 seconds of the holder going away (stopped, crashed, or its database connection gone).
- If the holder loses its lock connection, it logs `LEASE LOST`, stops writing auth state, closes the socket and exits with code 1. A process supervisor should restart it; it will then stand by or take over. `pnpm dev:up` does not restart it: check `.dev/logs/gateway.log` and run `pnpm dev:down && pnpm dev:up`.
- `wa:pair`, `wa:unpair` and `wa:resume` take the lease first. If a connected gateway holds it, they print `Shard 0 is in use…` and exit without touching anything: stop the gateway first. A gateway that is unpaired or halted does not hold the lease, so these commands run while it waits.

## Health

The gateway serves `GET http://127.0.0.1:4600/health` (port from `WA_HEALTH_PORT`; localhost only):

```bash
curl -s http://127.0.0.1:4600/health
# {"driver":"baileys","connected":true,"paired":true,"leaseHeld":true,"halted":false,
#  "lastInboundAt":"…","lastOutboundAt":"…","reconnects":0,"decryptFailures":0,
#  "transactionFailures":0,"sentToday":12}
```

It holds states, times and counts only: no numbers, ids or text. Counts start at zero when the process starts. `paired`, `leaseHeld` and `halted` are `null` with the simulator. If the port is taken, for example by a second gateway on the same machine, the log says `health: not listening…` and the gateway runs without it.

What to look for:

- `connected: false` with `leaseHeld: false` and `halted: false`: either unpaired or standing by. The log says which.
- `reconnects` climbing: the link keeps dropping. The backoff now grows to 60 s and resets only after a minute of stable connection.
- `decryptFailures` or `transactionFailures` climbing: Baileys could not decrypt messages. A few after a restart are normal; a steady rise means sessions are out of sync.

## Daily send cap

Sends per number are counted per UTC day, in memory (`apps/gateway/src/send-cap.ts`):

- At 400 sends (80% of the soft cap of 500) the log warns.
- Above 500, proactive messages (routines and reminders) are not sent. Their outbox rows end `failed` with error `daily_cap`. Replies to people who just wrote in still go.
- At 1,000 every send is blocked until 00:00 UTC, and the log says `HARD daily send ceiling reached`.

These are Rift's own conservative numbers, not WhatsApp limits.

## Disconnects, halts and unpairing

- Ordinary disconnects reconnect with backoff (1 s, doubling to 60 s). Queued outbox messages wait for the reconnect; they are not failed.
- If the device is removed on the phone (401), another session takes the number (440), or WhatsApp refuses the connection (403), the gateway **halts**:
  - It logs one `whatsapp: HALTED (…)` line saying what happened and what to do.
  - It stores a halt marker next to the auth state, closes the socket and gives the lease back.
  - It does not reconnect, even after a restart, so it never keeps knocking on WhatsApp. `/health` shows `halted: true`.

What to do on a halt:

- **401 logged out:** re-pair. Run `wa:unpair`, then `wa:pair`. The waiting gateway picks up the new pairing by itself.
- **440 replaced:** find what else used the number, such as another gateway, the channel-layer harness, or an old process. Stop it, then run `pnpm --filter @rift/gateway wa:resume`.
- **403 forbidden:** the number may be restricted or banned. Look at the phone first, and run `wa:resume` only if WhatsApp works there. If it does not, follow the ban response in ADR-0002 §5.

`wa:resume` clears only the halt marker and keeps the pairing. A waiting gateway reconnects within a few seconds.

To unlink and forget the session:

```bash
source .dev/env.sh
pnpm --filter @rift/gateway wa:unpair   # refuses while a connected gateway holds the lease: pnpm dev:down first
```

`wa:unpair` logs the device out (it disappears from Linked devices) and clears `app.wa_auth`, halt marker included. If WhatsApp can't be reached, it still clears the stored state; remove the device on the phone yourself. Then remove the `WA_DRIVER=baileys` line, or set it back to `sim`.

## A parent's own WhatsApp (read-only, ADR-0030)

This is different from everything above: the account is a WhatsApp a **parent links** (their own, a child's, or another phone they have in hand; several each since 2026-10-22), linked as one more device, and Otie only reads the groups they pick. Otie's own number (`WA_RIFT_NUMBER`) is refused (`otie_number`), and so is an account already live in Otie (`already_linked`).

- **Runs with `WA_DRIVER=baileys` only.** The gateway starts `OwnWaManager` next to the Otie number. The simulator has no linked devices, so locally (`sim`) it logs `own whatsapp: not run with the simulator` and does nothing. Tests use a fake socket behind the real read-only facade.
- **Never pair a real personal account for testing.** Not yours, not a teammate's: it puts that number at ban risk and stores other people's messages. Fictional fixtures only (AGENTS.md).
- **Kill switch:** `OWN_WA_READ=0` on the gateway, toolhost and portal. On by default. Off closes the sockets with `end` (links stay and resume when it's back on), hides `whatsapp_chats_read`, and makes the portal answer `paused` for link and pick. Unlink and delete still work.
- **Retention:** `OWN_WA_RETENTION_DAYS` (default 60). The gateway sweeps hourly, even with `OWN_WA_READ=0` or the simulator.
- **Keys** use the same key provider as the Otie number (`WA_AUTH_KMS_KEY_ID`, or `WA_AUTH_DEV_KEY` locally), in `app.own_wa_auth`, bound to the session id. Every key write is a KMS call (see cost-model.md).
- **`/health`** has `ownWhatsApp: {sessions, linked}`: watch it with the RSS, since there is no limit on phones per parent (ADR-0030 §10).
- **Locks:** one Postgres connection holds every session's advisory lock (`OWN_WA_LEASE_KEY`, "OWNW"). If it drops, every personal session closes and the next poll picks them up again.
- **What it never does:** send, react, mark read, show typing, leave a group or ask the phone for history. The socket it holds has no such methods. It never creates a chat row, a turn or an outbox row, and never wakes a box.
- **Log lines** carry only the session id's last 8 characters and an event (`linked`, `unlinked`, `ended (logged_out)`, `refused: Otie's own number`, `refused: already linked in Otie`). The number typed for a pairing code is never logged. Never numbers, group names or text.
- **When a person unlinks** in the portal, the keys are wiped at once and the gateway logs the device out within ~5 s. If the gateway was down, the device stays in the phone's Linked devices list, dead; the person can remove it there.

## Known limits

- Baileys warns that disabling history sync (which Rift does, ADR-0002 §3) can leave LID↔phone mappings unknown. An allowlisted contact whose message arrives with only a LID is then dropped (fail closed), and the log says `inbound dropped (unmapped_lid)`. Ask them to message again. The mapping is often learned after the first exchange.
- The lease is a session-level advisory lock, so the gateway needs a direct (or session-mode pooled) Postgres connection; behind a transaction-mode pooler it would not hold.
- The lease covers one number per process, and failover takes up to about 5 s once the holder's session is gone. A holder cut off by a silent network drop may take up to about 20 s to notice and exit. Keep stop-before-start deploys.
- The daily send count is in memory, so a restart starts it again at zero.
- Every key write calls the key provider. Locally that is cheap. With KMS, roughly every message sent or received (each Signal session update) costs a `GenerateDataKey` call.
- "Delete for everyone" wipes only Rift's message store. Anything the model already did with the text (a saved memory fact, the CLI session transcript in the box) is not touched.
- Admin deletes in groups are honoured, whoever deleted the message.
- Don't use the channel-layer harness (`pnpm --filter @rift/channels live`) with a personal number: it has no allowlist, and its demo bot replies to anyone who writes.
