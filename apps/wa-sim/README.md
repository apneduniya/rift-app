# @rift/wa-sim — WhatsApp simulator (dev only)

A fake WhatsApp for building and testing Otie locally, with no phones, SIMs or ban risk. It has a WhatsApp-like UI where you play the people, and a `/bot` WebSocket where a bot logs in as the Otie account. Staging can run it instead of the real number (`deploy/staging/whatsapp-mode.sh sim`, [staging README](../../deploy/staging/README.md)); production never does.

**What it covers:** everything above the Baileys socket. That means the `ChannelAdapter` contract, inbound normalisation, the reply-first gate, pacing, idempotency, numbered choices, group addressing, mentions, quotes, forwards and media. **What it doesn't cover:** Baileys itself, pairing, LIDs, encryption and real-network behaviour. Those checks stay on real phones, in [`packages/channels/LIVE-TEST.md`](../../packages/channels/LIVE-TEST.md).

Everyone in the simulator is fictional and uses the unassigned country code **+999**; the server refuses any other number. Otie is `+99900000000` by default.

## Run

```bash
pnpm install
pnpm --filter @rift/wa-sim dev            # terminal 1: server + UI with hot reload → http://localhost:4800
pnpm --filter @rift/channels sim-bot      # terminal 2: the demo bot logs in as Otie
```

- Open <http://localhost:4800>. You start as Priya. The first run seeds Priya, Arjun, Ravi (driver) and Otie, plus a **Family** group with Priya, Arjun and Otie.
- Try it: open the **Otie** chat (💬 → Otie), send `menu`, then reply `1 3`. You should get "Saved: Ava swim Fri 4pm; Bin day Thu." `probe` shows that the reply-first gate blocks Otie from messaging Ravi, who has never written to it. In Family, plain messages get no reply, while `@Otie menu` (type `@` to autocomplete) does.
- `pnpm --filter @rift/wa-sim start` builds the UI and serves it without hot reload.
- `pnpm --filter @rift/wa-sim dev --reset` wipes the state and re-seeds it. State is kept in `apps/wa-sim/.data/`, which is gitignored: `state.json` plus uploaded media.

| Env                 | Default                   | Notes                              |
| ------------------- | ------------------------- | ---------------------------------- |
| `WA_SIM_PORT`       | `4800`                    |                                    |
| `WA_SIM_HOST`       | `127.0.0.1`               | local only by default              |
| `WA_SIM_BOT_TOKEN`  | `dev-bot-token`           | a dev token, not a secret          |
| `WA_SIM_RIFT_PHONE` | `+99900000000`            | must be +999                       |
| `WA_SIM_DATA_DIR`   | `apps/wa-sim/.data`       |                                    |
| `WA_SIM_URL`        | `ws://localhost:4800/bot` | for `sim-bot` / `SimulatorAdapter` |

## Being several people at once

- The **Acting as** menu (top left) switches who you are in this tab.
- Each tab remembers its own person, so you can open another tab and be Arjun while the first tab stays Priya. You can also go to 👥 People → **New tab**, or use `http://localhost:4800/?as=Arjun`.
- In 👥 People you can add or rename people. New people get the next free `+9991000000N` number.
- Ticks work as in WhatsApp. One tick (✓) means sent. Two ticks (✓✓) mean delivered, which happens once a tab is acting as that person, or once the bot is connected for Otie. Blue ticks mean read, which happens once that person opens the chat. The demo bot doesn't send read receipts; ban hygiene keeps them off by default.
- `?as=<name>` with a name nobody has yet creates that person (the portal's dev sign-up opens the simulator this way). wa.me-style links prefill a chat, which helps when testing the reverse OTP in ADR-0015: `http://localhost:4800/?as=Priya&phone=99900000000&text=Hi%20Otie!%20My%20code%20is%20ABCD-EFGH`.

## What the UI does

It has a chat list with unread counts, last messages and search, plus new chats and new groups (Otie is optional). Group info lets you see members, admins and who added whom, add or remove members (admins only), rename the group and leave it. In a chat:

- **Reply:** hover a message and click ↩, double-click it, or swipe right on touch screens.
- **Messages:** forward ↪, edit your own text ✎ (shown as "Edited"), delete for everyone 🗑, and use @mention autocomplete in groups.
- **Reactions:** hover a message and click ☺ (or right-click / long-press it) for 👍 ❤️ 😂 😮 😢 🙏. One reaction per person, shown under the bubble; pick the same one again, or tap the pill, to remove yours.
- **Media and emoji:** attach images or documents 📎, record a voice note 🎤 with the browser's MediaRecorder, and pick emoji.
- **Status:** typing indicators, and online or last-seen presence. Otie is shown online only if the bot sets its presence.
- **Rules:** group changes appear as WhatsApp-style system messages. A message Otie sends to someone who never wrote first gets a red **reply-first violation** marker.
- **Formatting:** messages show WhatsApp's \*bold\*, \_italic\_, \~strike\~, \`code\` and \`\`\`monospace\`\`\` and tappable links, as the phone app does (`src/shared/whatsapp-text.ts`); the chat list shows them without the markers.
- **Layout:** wide screens look like WhatsApp Web. Narrow screens look like the phone app, one pane at a time; its ⋮ menu holds **Acting as**, People and New group.
- **Phone view:** `?view=phone` shows the phone app inside a phone frame on any screen, for demos and screen recordings (`?as=Maya&view=phone`). A caption under the frame says it's the simulator. The calls, camera and other tabs are drawn, not working.

## How a bot connects

Use `SimulatorAdapter` from `@rift/channels`. It implements the same `ChannelAdapter` as `BaileysAdapter`, and it applies the same injected `canMessage` gate, `OutboundPacer`, idempotency and `renderWhatsApp` through the shared `OutboundGate`:

```ts
const adapter = new SimulatorAdapter({ url, token, shard: 0, canMessage, pacer });
await adapter.start(async (event) => {
  /* InboundEvent, exactly as from Baileys */
});
```

The wire protocol is in [PROTOCOL.md](./PROTOCOL.md).

## Tests

`pnpm --filter @rift/wa-sim test` covers:

- state rules: groups, membership system messages, mentions, ticks and presence;
- the bot protocol, against an in-process server on a random port;
- an end-to-end run: a fake person ↔ `SimulatorAdapter` + `DemoBot` (`menu` → `1 3` → "Saved: …", probe, group addressing, media).

Tests keep state in memory and never touch `.data/`.

## Layout

- `src/server/` holds the server (Node `http` + `ws`): `state.ts` (rules), `bot-hub.ts` (`/bot`), `ui-hub.ts` (`/ui`), `media.ts` and `store.ts`.
- `src/shared/` holds the model, the UI protocol and mention parsing, used by both the server and the UI.
- `src/ui/` is the React UI, built by Vite into `dist/ui` and served as Vite middleware during `dev`.
