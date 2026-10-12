# wa-sim bot protocol, version 1

How a bot logs in to the simulator as the Rift account. `SimulatorAdapter` in `@rift/channels` is the reference client. The types live in `packages/channels/src/simulator/protocol.ts` (`@rift/channels/simulator-protocol`), and that file is the source of truth.

## Connection

- One WebSocket at `ws://<host>:4800/bot`, carrying JSON text frames.
- The first frame must be `hello`. The server closes the socket if it gets anything else, or if 5 s pass with no `hello`.
- Only one bot at a time. A new login closes the old socket with `4409`, mirroring WhatsApp's "connection replaced".

| Close code | Meaning                                    | Adapter state                 |
| ---------- | ------------------------------------------ | ----------------------------- |
| 4401       | Missing, late or wrong `hello` / bad token | `unauthorized` (terminal)     |
| 4409       | Another bot logged in as Rift              | `replaced` (terminal)         |
| 4426       | Protocol version mismatch                  | `version_mismatch` (terminal) |
| other      | Server stopped, network drop               | `reconnecting` with backoff   |

## Bot → server

| `type`        | Fields                                                                               | Reply                                     |
| ------------- | ------------------------------------------------------------------------------------ | ----------------------------------------- |
| `hello`       | `protocol: 1`, `token` (`WA_SIM_BOT_TOKEN`)                                          | `welcome` or a close                      |
| `send`        | `requestId`, `chatId` **or** `to` (E.164), `text`, `quotedId?`, `mentions?` (phones) | `ack {messageId, chatId}` or `error`      |
| `typing`      | `chatId`, `state: "composing" \| "paused"`                                           | none (shown in the UI)                    |
| `presence`    | `state: "available" \| "unavailable"`                                                | none                                      |
| `read`        | `chatId`, `messageIds`                                                               | none (blue ticks for the sender)          |
| `media.get`   | `requestId`, `mediaId`                                                               | `media {mimeType, dataBase64}` or `error` |
| `group.leave` | `requestId`, `chatId`                                                                | `ack` or `error`                          |
| `react`       | `requestId`, `chatId` **or** `to`, `messageId`, `emoji` (one emoji; `""` removes)    | `ack {messageId, chatId}` or `error`      |

- `send` with `to` opens the 1:1 chat if it doesn't exist, as WhatsApp does. The simulator does **not** enforce reply-first. That is the adapter's job, and a message Rift sends first is shown in the UI with a red "reply-first violation" marker. An unknown number returns `error`.
- Write mentions in `text` as `@<digits>` and list the phones in `mentions`. The UI shows them as `@Name`.
- Rift never shows as online unless the bot sends `presence: available`. This matches the ban-hygiene setting `markOnlineOnConnect: false`.
- `react` sets Rift's reaction to a message in that chat (one per person, as in WhatsApp). The `ack`'s `messageId` is the reaction's own id, never the reacted message's.

## Server → bot

| `type`       | Fields                                                                                                           |
| ------------ | ---------------------------------------------------------------------------------------------------------------- |
| `welcome`    | `protocol`, `self {id, phone, name}`, `chats [{id, kind, name, members (phones)}]`                               |
| `message`    | `message` (below)                                                                                                |
| `reaction`   | `reaction {id, chatId, chatKind, from, messageId, messageSenderPhone, emoji, timestamp}`; `emoji` `""` = removed |
| `edited`     | `editId`, `message` (the message as it is now, same shape as below; `message.id` is the edited message)          |
| `deleted`    | `deletion {id, chatId, chatKind, from, messageId, timestamp}`: deleted for everyone by its sender                |
| `membership` | `event {chatId, chatName, action: created\|added\|removed\|left, actor, participants, members, timestamp}`       |
| `receipt`    | `chatId`, `messageId`, `by` (phone), `status: sent\|delivered\|read`, for Rift's own messages                    |
| `ack`        | `requestId`, `messageId?`, `chatId?`                                                                             |
| `media`      | `requestId`, `mimeType`, `dataBase64`                                                                            |
| `error`      | `requestId?`, `code`, `message`                                                                                  |

`message`:

```jsonc
{
  "id": "3EB0…",
  "chatId": "g-…", // or "d-…" for 1:1
  "chatKind": "group", // or "direct"
  "chatName": "Family", // groups only
  "from": { "id": "p-…", "phone": "+99910000001", "name": "Priya" },
  "text": "@99900000000 add swim", // mentions as @<digits>; with media this is the caption
  "mentions": ["+99900000000"],
  "quoted": { "id": "3EB0…", "senderPhone": "+99900000000" }, // optional
  "forwarded": false,
  "media": [
    { "id": "m-…", "kind": "audio", "mimeType": "audio/webm", "size": 5120, "voice": true },
  ],
  "timestamp": 1760000000000,
  "offline": true, // optional: queued while the bot was away
}
```

- The bot receives **every** message in every chat Rift is in, including group messages that don't mention Rift. The adapter decides `addressedToRift` itself: true for 1:1 chats, and in groups only when Rift is mentioned or quoted. This mirrors what Baileys delivers.
- Rift's own messages and system messages ("Priya added Arjun") are never sent as `message`. Group changes arrive as `membership` instead.
- Messages that arrive while no bot is connected stay at one tick. They are delivered in order after the next `welcome`, with `offline: true`.
- `reaction`, `edited` and `deleted` are sent for other people's actions in chats Rift is in, never for Rift's own. Each carries its own unique `id` / `editId`. Unlike messages they are **not** queued while the bot is offline (real WhatsApp does deliver deletes from the offline backlog, and the Baileys adapter honours them).

## Versioning

Bump `SIM_PROTOCOL_VERSION` for any breaking change, and update this file and the adapter in the same PR. Additive changes keep the version: `react`, `reaction`, `edited` and `deleted` were added in version 1, and a bot that doesn't know them ignores the events.
