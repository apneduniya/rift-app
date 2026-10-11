# @rift/channels

Channel layer (ADR-0002). Nothing outside this package imports a channel library (Baileys).

- `ChannelAdapter`, `InboundEvent`, `OutboundMessage`: the normalised contract the worker uses.
- `renderWhatsApp` / `parseChoiceReply`: choices as a numbered list that works on every WhatsApp client; answers read as digits, "all" or "none", and nothing else is guessed.
- `mayMessage` / `mayPostInGroup`: the reply-first rule. Rift never messages an identity that hasn't messaged it, never after STOP, and in groups only replies to a mention after the person who added Rift confirms privately.
- `OutboundPacer`: per-number token bucket with jitter, so bursts like the 7:00 briefs are spread out. `withinProactiveCap` sets the per-user daily limit.
- `toE164` / `jidToE164`: phone numbers parsed with libphonenumber, defaulting to Singapore (or India), never assuming US.

The Baileys adapter, which owns the socket, keeps its auth state encrypted in Postgres and holds the single-owner lease, comes next.
