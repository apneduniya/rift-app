# WhatsApp live test (dev only)

Checks the Baileys adapter on real phones. For everything above the Baileys socket (bot logic, reply-first, choices, groups, media handling), use the local simulator instead, which needs no phones: [`apps/wa-sim`](../../apps/wa-sim/README.md) with `pnpm --filter @rift/channels sim-bot`. This checklist is for what only a real phone can show: pairing, LIDs, real delivery and presence.

Needs:

- **Phone A — the test "Rift" number:** a WhatsApp account on a spare SIM or eSIM. Use a test number, not the production Rift number, so a mistake can't get the real number banned (ADR-0002 §3, ADR-0012 local dev).
- **Phone B — the "user":** any other WhatsApp account, for example your own.

## Run

```bash
pnpm install
RIFT_TEST_NUMBER=+65XXXXXXXX pnpm --filter @rift/channels live   # phone A's number
```

1. The terminal prints an 8-character **pairing code**.
2. On phone A: WhatsApp → Settings → Linked devices → Link a device → **Link with phone number instead**, then enter the code.
3. The terminal shows `[state] {"status":"open"}`. Phone A now lists a linked device.

The pairing is saved in `packages/channels/.wa-dev/` (gitignored), so later runs need no code. To unpair, run `pnpm --filter @rift/channels live -- --reset` and remove the device on phone A.

## Checklist (send from phone B to phone A)

| #   | Do                                                      | Expect                                                                       |
| --- | ------------------------------------------------------- | ---------------------------------------------------------------------------- |
| 1   | Don't message yet                                       | Rift sends nothing. Reply-first means it never writes first                  |
| 2   | Send "hello"                                            | `[inbound] … text="hello"`, then a reply quoting it                          |
| 3   | Send `menu`                                             | A numbered list of 3 items, plus "Reply with the numbers you want…"          |
| 4   | Reply `1 3`                                             | "Saved: Ava swim Fri 4pm; Bin day Thu."                                      |
| 5   | Send `probe`                                            | "Reply-first works: messaging someone who never wrote to Rift was blocked."  |
| 6   | Send a voice note                                       | `media=voice`, and a reply with its size in bytes                            |
| 7   | Send a photo with a caption                             | `media=image`, and a reply with the caption                                  |
| 8   | Forward any message                                     | `forwarded=true`                                                             |
| 9   | Reply (swipe) to one of Rift's messages                 | `reply=yes`                                                                  |
| 10  | Add phone A to a test group; post without mentioning it | Logged with `addressed=false`; **no reply**                                  |
| 11  | In the group, @-mention phone A                         | `addressed=true`, and a reply in the group                                   |
| 12  | Ctrl-C, then run again                                  | "Already paired"; messages still work                                        |
| 13  | Watch phone A's contact in phone B's chat               | It never shows "online" because of the harness                               |
| 14  | Remove the linked device on phone A                     | `[state] {"status":"logged_out"}`, and the harness stops instead of retrying |

The log masks numbers and ids to their last 4 characters and shows at most 80 characters of text. Don't paste logs from real people's chats into tickets.

Known limits:

- Media download works only for messages received during the run.
- A sender WhatsApp shows only by its private id (LID) appears as `kind=lid`. That's expected for some contacts.
