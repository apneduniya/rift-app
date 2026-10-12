# Testing with real WhatsApp

> Status: **Draft** · 2026-10-12 · Owner: Adarsh · How to run the local stack on a real WhatsApp number instead of the simulator (ADR-0002 as built).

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

`wa:pair` refuses if the number is already paired. It handles the restart WhatsApp requests right after linking (code 515), saves the encrypted credentials, and exits. It gives up after 5 minutes or on Ctrl-C, and keeps nothing.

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

## Disconnects and unpairing

- Ordinary disconnects reconnect with backoff.
- If the device is removed on the phone, the gateway gets a 401 ("logged out"). It stops, and logs that re-pairing is needed.
- If another session takes the number (440), or WhatsApp refuses the connection (403), it also stops and logs it.

To unlink and forget the session:

```bash
pnpm dev:down     # stop the gateway first, or its session is replaced and it stops
source .dev/env.sh
pnpm --filter @rift/gateway wa:unpair
```

`wa:unpair` logs the device out (it disappears from Linked devices) and clears `app.wa_auth`. If WhatsApp can't be reached, it still clears the stored state; remove the device on the phone yourself. Then remove the `WA_DRIVER=baileys` line, or set it back to `sim`.

## Known limits

- Baileys warns that disabling history sync (which Rift does, ADR-0002 §3) can leave LID↔phone mappings unknown. An allowlisted contact whose message arrives with only a LID is then dropped (fail closed), and the log says `inbound dropped (unmapped_lid)`. Ask them to message again. The mapping is often learned after the first exchange.
- There is no single-owner lease yet (ADR-0002 §2). Run one gateway per number.
- Every key write calls the key provider. Locally that is cheap. With KMS, roughly every message sent or received (each Signal session update) costs a `GenerateDataKey` call.
- "Delete for everyone" wipes only Rift's message store. Anything the model already did with the text (a saved memory fact, the CLI session transcript in the box) is not touched.
- Admin deletes in groups are honoured, whoever deleted the message.
- Don't use the channel-layer harness (`pnpm --filter @rift/channels live`) with a personal number: it has no allowlist, and its demo bot replies to anyone who writes.
