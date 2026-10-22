# ADR-0030: Read the chats a parent picks from their own WhatsApp, through a read-only linked device

- **Status:** Accepted 2026-10-21 (Adarsh). **Amended 2026-10-22 (Adarsh): any phone, no limit, whose phone, child phones shared between parents** (§1, §6, §7, §10, "As built"). The **legal check** (PDPA Singapore, DPDP India, WhatsApp's terms for the linked account) is still pending: [Q26](../open-questions.md).
- **Date:** 2026-10-21; amended 2026-10-22
- **Deciders:** Adarsh (D5 in the [Otie UI mapping](../design/otie-ui-integration.md), 2026-10-21)
- **Notion record:** to be logged; narrows DEC-16 (personal WhatsApp linking) to reading only
- **Related:** ADR-0002 §8 (amended here), ADR-0007, ADR-0010 §4, ADR-0015 (amended here), ADR-0016 §8, ADR-0017 (pasted secrets), ADR-0021, ADR-0022 (C15), RIFT-30 (personal linking spike)

## Context

- The approved Otie prototype has **"Your own WhatsApp"** under Connections and in onboarding step 3 ("Your WhatsApp · Class, swim, tuition, family · Link"). The person links their own account as a linked device and picks the chats Otie may read (`#/connections/groups`; mapping rows N8, N9, O3, W14c, C7, C15).
- Family logistics live in groups Otie is not in: the class parents' group, swim, tuition. Asking every group to add the Otie number (ADR-0002 §7) does not work for groups the parent doesn't run.
- ADR-0002 and ADR-0015 cover **an Otie-owned number** only. ADR-0002 §8 deferred personal linking to "phase 2, behind a flag, after the RIFT-30 spike and explicit informed consent that names the ban risk". It also imagined sending approved replies from the person's own number. This ADR is that phase, narrowed to reading.
- This is a new trust boundary. Otie would hold:
  - **session keys for a person's own WhatsApp account**, which can read everything that account receives, and could send as them;
  - **messages from third parties** (other parents, teachers, coaches) who never signed up to Otie.
- Baileys 7.0.0-rc14 (MIT) is already the gateway's library (ADR-0002, ADR-0020). Checked in its source (`lib/Socket/chats.js`, `lib/Utils/process-message.js`, `lib/Socket/messages-recv.js`, `lib/Defaults/index.js`), 2026-10-21:
  - A newly linked device gets **history sync** from the phone: `INITIAL_BOOTSTRAP` and `RECENT` notifications, and `FULL` only with `syncFullHistory`. `shouldSyncHistoryMessage` decides which are downloaded. Baileys warns that turning all of them off loses the first LID mappings.
  - `fetchMessageHistory(count, oldestKey, ts)` asks the phone for **older** messages of one chat (`HISTORY_SYNC_ON_DEMAND`). It is a message to the person's own phone.
  - `groupFetchAllParticipating()` lists every group the account is in. A list of one-to-one chats exists only through history sync or app-state sync.

## Decision drivers

1. Third parties' messages and a person's own account keys are the most sensitive things Otie would hold. Minimise both.
2. **No way to act as the person.** Nothing Otie runs may send, react, mark read or show typing from their account.
3. A busy class group must never wake the household box per message (cost: Boat starts, ADR-0016 §8; whole-stack budget ~$60–70 a month for 50–100 users).
4. Everything read is outside content (ADR-0010 §4): fenced and taint-counting.
5. Each person decides for themself. It is opt-in per person, never on by default.

## Options considered

| Option | Pros | Cons |
|---|---|---|
| **A. Read-only linked device per person, groups they pick, stored in Postgres, read on demand** | Matches the prototype; no send path; no box wake per message; groups Otie isn't in | Unofficial client on the person's own number (ban risk to them); third parties' messages stored |
| B. Ask groups to add the Otie number (ADR-0002 §7) | Already built; everyone in the group sees Otie | Needs a group admin; class groups rarely agree; Otie is visible to every parent |
| C. Person forwards messages to Otie | No new boundary | Manual; misses most of it; the prototype promises more |
| D. Linked device that can also send approved replies (DEC-16 as first written) | One more convenience | A send path on someone's own number: ban risk and impersonation risk go up sharply. Not now |

## Decision

**Option A.** Each parent may link their own WhatsApp as a read-only linked device and pick the groups Otie may read. The default for everyone is not linked and no chats.

### 1. Who and what

- **Parents only** (`admin`, `co_admin`, ADR-0021). Children and child profiles can't link. That follows the existing role rules (only parents connect accounts, onboarding step 3, and the Vault), and children's data under DPDP s.9 (T15, Q10).
- ~~The linked account must be the person's own verified number~~ (superseded 2026-10-22). **Any phone** (Adarsh, 2026-10-22): a parent may link **any WhatsApp account they have in hand**, not only their own verified number, and **as many as they like** (no limit). There is no number check after pairing any more; the old `other_account` end reason stays readable for rows ended that way. Still refused at pairing, ending that link with its keys wiped:
  - **Otie's own number** (`otie_number`; the gateway knows it from `WA_RIFT_NUMBER`);
  - an account **already linked and live anywhere in Otie** (`already_linked`; found by a SHA-256 of the account's number, kept on the link only while it is linked).
- **Whose phone** (Adarsh, 2026-10-22). At link time the parent says whose phone it is: **"Mine"**, **a child in this family** (a picker of the family's child members and child profiles), or **"Someone else"**. Every link may have an optional label ("Work phone", "Aarav's phone"), up to 40 characters. Both are stored on the link.
- **Who sees and reads a link** (Adarsh, 2026-10-22):
  - a **child's phone** is shared with **both parents** (every admin and co-admin) of the family it was linked in: they can see it, read it, pick its groups, unlink it and delete what it saved. Only the parent who linked it relinks it (re-pairing needs the phone in hand);
  - every other link ("Mine", "Someone else") stays **private to the parent who linked it**;
  - **children never read any of these**, their own phone included.
- **Pairing code.** The code method needs the number of the account being linked, so the parent types it. It must be E.164 with its country code (checked in the portal and the database). It is kept only until the link is made or ends (cleared at `linked` and at every end, at most the 5-minute pairing window), returned only to the gateway while that code pairing waits, never to the portal, and never logged. QR needs no number.
- **Groups only in v1.** One-to-one chats are not listed or read. The list comes from `groupFetchAllParticipating`. Never listed: Otie's own number, groups the Otie number is already in (the gateway already reads those under ADR-0002 §7), and announcement-only community parents.
- **Allowlist, default none.** A group is read only after the person picks it. The gateway drops messages from other chats in memory, before anything is stored. The database function that stores a message refuses a chat that isn't picked, so the allowlist holds even if the gateway is wrong.

### 2. Read-only: no send path exists

- The personal session is a separate module (`apps/gateway/src/own-whatsapp/`). It never uses `ChannelAdapter`, `LiveWhatsAppAdapter`, the outbox, `OutboundGate`, `PresenceGate` or `app.wa_auth`.
- It holds the Baileys socket only behind a **read-only facade** (`ReadOnlyWhatsAppSocket`, `@rift/channels`): `ev.on`, `user`, `groupFetchAllParticipating`, `requestPairingCode`, `logout` and `end`. The facade is a new object that copies just these; the real socket is not reachable from it. `sendMessage`, `relayMessage`, `readMessages`, `sendPresenceUpdate`, `sendReceipt(s)`, `groupLeave`, `fetchMessageHistory` and every other method are absent. Read receipts and typing count as sending: third parties see them.
- Socket options: `markOnlineOnConnect: false` (the phone keeps its notifications), no link previews, `syncFullHistory: false`.
- **Protocol acks still happen.** Baileys sends delivery receipts and retry requests itself, as for the Otie number (ADR-0002 as built). Senders see two grey ticks, which the person's phone sends anyway. No blue ticks, since nothing marks read.
- Tests prove it (§9).

### 3. Keys

- Creds and Signal keys go in `app.own_wa_auth`, one row per key, keyed by the **session id**. A new session id is made at every pairing.
- **One data key per session** (Adarsh, 2026-10-22). When a session first starts, the gateway makes one data key with a single KMS `GenerateDataKey` and stores it wrapped on the session's link row (`own_wa_links.auth_key`, KMS context `{table: "own_wa_auth", session, use: "session_key"}`). Each later start unwraps it once (one `Decrypt`) and keeps it in memory for the life of the socket, zeroed when the session stops. Every value is sealed locally with it (AES-256-GCM, `@rift/crypto` `SessionDataKey`, a version 2 envelope) with the associated data `{table: "own_wa_auth", session, key}`, so a row copied to another session or key won't decrypt. A Signal key write never calls KMS.
- **No rotation:** one key for the session's whole life. A new pairing is a new session id with no key. Unlink, and every other end (§7), deletes the wrapped key with the session keys.
- Rows written before session keys (per-record envelopes, version 1) still read through the key provider; writes are always the new format. Same key provider as the Otie number (`WA_AUTH_KMS_KEY_ID`, or `WA_AUTH_DEV_KEY` locally, refused in production). The Otie number's `wa_auth` and every other envelope user are unchanged.
- System-only: RLS forced, no policies, no table grants. Only the `gw_own_wa_auth_*` functions reach it, and `gw_own_wa_auth_set` writes only while the session is `pairing` or `linked`. A socket still open after an unlink can't write keys back.
- Plaintext exists only in the gateway's memory. Never in model context, tool results, the portal, logs or `/health`. The gateway's console guard (libsignal prints sessions) and the quiet Baileys logger apply to these sockets too.
- **One owner per session.** A Postgres advisory lock per session, in its own namespace (`OWN_WA_LEASE_KEY` = `0x4f574e57`, "OWNW", with the session's lock number), so two gateways never run the same session. All of a gateway's session locks share one dedicated Postgres connection (40 sessions, one connection). It is separate from the Otie number's `WA_LEASE_KEY` (ADR-0002 §2).

### 4. Pairing (portal and gateway, through Postgres)

1. The parent asks to link in the portal (QR, or a pairing code for the number they type; since 2026-10-22 any phone, §1). `own_wa_request_link` adds a new link row in `pairing` with a new session id; `own_wa_relink` re-pairs one of their ended links (§7).
2. The gateway's session manager polls `gw_own_wa_sessions` (every 5 s). It opens a socket for each `pairing` and `linked` session it can lease.
3. It writes the QR string or the 8-character code to the owner's row with a 60-second expiry (`gw_own_wa_pairing`). The portal polls `own_wa_state`, which only the owner can read, and draws the QR. Pairing stops after 3 minutes with nothing scanned (`pair_expired`).
4. On `pair-success`, the gateway refuses Otie's own number, then `gw_own_wa_linked` refuses an account already live in Otie (§1), or stores `linked`, clears the QR, code and typed number, and resumes that link's picked chats from their cursors.
5. The gateway lists the groups (`gw_own_wa_chats_sync`): names and sizes only, no participants. It refreshes the list on group updates and every 6 hours.

### 5. Ingest: Postgres only, no box, no turn

- For a message in a picked group: text only (captions included, media itself never downloaded), sender as a display label (their WhatsApp push name, or "Someone"), never their number. Pasted secrets are redacted with the gateway's `scrubSecrets` before storage (ADR-0017). Text over 4,000 characters is cut.
- It goes to `app.own_wa_messages` through `gw_own_wa_ingest`, de-duplicated on `(chat, WhatsApp message id)`. The chat's **cursor** (`cursor_at`, `cursor_id`) moves forward with it.
- "Delete for everyone" deletes the stored copy. An edit replaces its text.
- The person's own messages in those groups (`fromMe`) are stored too, labelled "You": they are part of the conversation.
- **Nothing else happens per message.** No `app.messages` row, no turn, no `BoxWaker`, no outbox, no read receipt. That is the cost rule: a group with 300 messages a day costs 300 small inserts and 0 box starts.

### 6. Reading: a tool, fenced and tainted

- **`whatsapp_chats_read`** (`packages/tools`) returns the recent messages of the picked or disconnected groups the caller may read: one group by name or all, the last 1–7 days, capped at 300 messages and 24,000 characters, newest kept. Each group has its name, **which phone it came from** (the link's label, else "your phone", or "<child>'s phone"; 2026-10-22), `picked`/`disconnected <date>`, and a possible gap (§7). A name that matches the same group on two phones returns both.
- Descriptor: `untrusted("apps.read")`. It is automatic (reading the person's own data), and `runTool` marks the turn tainted before it runs, so no standing grant applies to an outward action later in the turn (ADR-0010 §4, as built). The toolhost fences the result as `<untrusted source="whatsapp chat">…</untrusted>` (`UntrustedSource` in `@rift/core`).
- **Private chat only** (group turns get `PRIVATE_ONLY`). Through `own_wa_messages_for_me` in the caller's RLS session: **the caller's own links, plus the family's child-phone links if the caller is a parent** (Adarsh, 2026-10-22). A co-admin can't read the admin's "Mine" or "Someone else" phones, and the reverse. **Children read nothing**, not even their own phone; a former parent (now a child in another family) reads nothing but can still delete (§7).
- The model summarises inside a turn the person already started ("anything from the class group?"), so reading costs no extra box start.
- **Feeding Family Week and School (C15) is deferred.** When built, it runs inside the existing week refresh or the daily summary run in batches (one pass over the day's messages per family), never per message, and never as a new routine with its own starts. Whatever it adds to a family page carries the source label ("WhatsApp: Class 3B parents").

### 7. Unlink, relink, delete (Adarsh, 2026-10-21; per link since 2026-10-22)

**Per link** (Adarsh, 2026-10-22). Everything below applies to one linked phone: chats, messages, cursors, gaps, keys and the session's data key hang off the link, not the person. Unlinking one phone leaves the others live. **Relink** re-pairs a specific ended link (the linker only): a new session id and a new data key on the same link, so its picked groups resume from their cursors; a child's phone can't be relinked once that child has left. **Delete** on a phone erases its saved messages; on an ended phone it also removes the phone from the list. A child's phone may be unlinked and deleted by either parent.

| Action | Session keys | Stored messages | Picked chats | Items already on family pages |
|---|---|---|---|---|
| **Unlink** (portal, or "Linked devices → Log out" on the phone, which the gateway sees as 401) | **Wiped at once** (the device session is dead anyway) | **Kept** | Stay picked, marked `disconnected` with the time | Kept, with their source label |
| **Unpick one chat** | — | **Kept** | That chat `disconnected`, not picked | Kept |
| **Relink** (pairs a new session) | New | Kept | Picked chats resume: `disconnected` cleared | — |
| **Delete saved messages from this chat** | — | **Deleted** for that chat; its cursor is reset | An unpicked chat's row (its name) goes too | Kept: they are the family's data now. Removing them is done on that page |
| **Delete all** | — | **All deleted**; every cursor reset | Unpicked chats' rows go; picked ones keep only name and pick | Kept, as above |

- **Disconnected content is still used.** The tool returns it labelled "chat disconnected <date>". Retention (§8) still applies.
- **Relink resumes from the cursor.** On the new session's history sync, the gateway ingests `INITIAL_BOOTSTRAP` and `RECENT` messages only for picked chats, only newer than that chat's cursor, de-duplicated on the message id. Everything else in the sync is dropped in memory. `FULL` is never requested.
- **What the gap backfill can and can't do** (from Baileys' source, not verified on a live account):
  - Can: the phone sends recent messages of recent chats to a new device, so a short gap is usually filled.
  - Can't: how far back `RECENT` reaches is the phone's choice and isn't documented. A long gap, a chat with many messages in it, or a phone that's offline at link time will leave holes. Messages deleted meanwhile don't come back. Media is never fetched anyway.
  - Not used: `fetchMessageHistory` (on-demand older history). It sends a request message to the person's own phone, which the facade forbids. It could fill holes later, as a separately reviewed exception.
  - So the chat records the gap: `gap_from` (disconnected) and `gap_to` (resumed). The tool says "messages between X and Y may be missing" until a backfilled message older than the resume time arrives for that chat.
- **First link: no backfill.** Chats are picked after linking, so there's nothing to resume; reading starts when a chat is picked.
- **Deletion timing.** Deletes run at once, in one transaction. Backups keep deleted rows until they age out: the WAL archive and base backups on S3 are under Object Lock for **14 days** (ADR-0012 v1), and the daily EBS snapshots are kept 7 days (cost-model.md). So erased messages leave the live database at once and the backups **within 14 days**. The privacy notice says so.
- Removing the person's account (ADR-0015 §8, `users` delete) cascades to every table here.
- **Leaving or being removed ends the link** (Adarsh, 2026-10-22). Linking is for parents (§1), so when a parent leaves or closes their family, is removed from it, or leaves a family of their own to join another as a child, their session ends in the same transaction, exactly as an unlink: keys wiped, picked chats `disconnected` with the gap from then, messages and cursors kept (retention still applies). The audit event is `own_wa.unlinked` with reason `left_household` or `removed`, and the portal shows that reason. The gateway's poll then logs the device out, as after an unlink. No function demotes a parent today; one added later must do the same.
- **Every link the person made ends** (2026-10-22), child phones included: their session keys go with them. The other parent still sees an ended child phone and may delete what it saved. **A child's phone also ends when that child leaves the family or is removed** (`child_left`), whoever linked it.
- **Former parents can still delete** (2026-10-22). Someone who has saved messages or ended links, and is no longer a parent (for example, they left and joined another family as a child), sees a delete-only view of their own links on Connections: no reading, picking or linking.
- **Relinking after leaving is intended** (Adarsh, 2026-10-22). Someone who leaves their family becomes admin of a new family of their own on their next sign-in (`ensure_my_household`). As a parent again they can relink their ended links (`own_wa_relink`), and the picked groups resume from their cursors. A child's phone from the old family can't be relinked: that child isn't in the new family (`unknown_child`).

### 8. Retention and privacy (PDPA, DPDP)

- **Messages are kept 60 days** (`OWN_WA_RETENTION_DAYS`, default 60), whether the chat is picked or disconnected. The gateway's hourly sweep (`gw_own_wa_purge`) deletes older rows. The cursor lives on the chat row, so it survives the purge.
- Purpose limitation: used only to answer that parent and, later, their family's pages (C15). Never memory facts on their own, never another member's turn, never a group reply.
- **No consent screen** (Adarsh, 2026-10-22; first written as a consent step in the portal). Linking is optional and a deliberate act by the person: they choose to link, scan the code on their own phone and pick each group. What Otie reads (only picked groups), that other people's messages in those groups are stored for 60 days, the ban risk (§10), and how to unlink and delete are described in the privacy notice and help instead (neither is written yet; both are needed before real users link). Whether that is enough is in the legal check (Q26). Each step is still recorded in `audit_event` (`own_wa.linked`, `own_wa.picked`, `own_wa.unlinked`, `own_wa.deleted`), counts and ids only, never text.
- **Third parties never consented.** Under PDPA, "deemed consent" and the "business improvement" exceptions are unlikely to cover a service storing other parents' messages. India's DPDP Act excludes personal data an individual processes "for any personal or domestic purpose" (s.3(c); subsection not checked), but Otie is a data fiduciary processing it for them, so the exclusion probably doesn't reach Otie [unverified]. **This needs the pending legal check (Q26) before real users**, including whether third parties need a way to ask for erasure without an account (today: support email; the parent can delete).
- Children's messages in a class group (another child posting) are third-party children's data: in Q26 and Q10.
- **Where the text goes when read.** The tool's result enters the parent's own Claude or ChatGPT session in their box, on their consumer plan, which may train on it by default (T21). So third parties' messages reach a consumer AI account they have no relationship with. The connect flow already asks people to turn training off; that is a nudge, not a control. This is the main processor question for Q26.
- **Retention runs even when paused.** The hourly sweep runs in the gateway whatever `OWN_WA_READ` or the driver says, so a pause never keeps messages past 60 days. It also ends pairings nobody finished.

### 9. Tests that hold this

- **No send path:** the facade has none of the forbidden methods (type-level `@ts-expect-error` and at runtime). A fake socket's send, read, presence and receipt spies stay at 0 through pair, ingest, relink and unlink. A source scan shows `own-whatsapp/` never imports the outbox, `ChannelAdapter`, `OutboundGate` or `PresenceGate`.
- **Keys:** the app role can't select `own_wa_auth` (also through `withUser`). An envelope copied to another session doesn't decrypt. Tool and portal results contain no creds. Writes after unlink are refused.
- **Allowlist:** an unpicked chat's message is dropped by the gateway, and the SQL function refuses it.
- **Unlink and delete:** keys gone; chats `disconnected`; messages and cursor kept; relink resumes without duplicates; delete removes messages (and the unpicked chat's row); items on family pages stay.
- **Taint:** the tool marks the turn tainted, the result is flagged untrusted and fenced as `whatsapp chat`.
- **No box per message:** a burst of 500 group messages gives 0 calls to wake, enqueue a turn or start a box, and 0 rows in `messages` or `turns`.
- **Retention:** old messages go, picked or disconnected; cursors stay.

### 10. Risks (accepted by Adarsh, 2026-10-21, legal check pending)

- **WhatsApp may ban the person's own number** for using an unofficial client (ToS bars automated access; the Help Center says unofficial clients can be banned). Unlike the Otie number (T8), this is the person's real account. Mitigations: read-only (no sends, the strongest ban signal), no presence, no read receipts, one socket per account, backoff on disconnects, halt on 403 (the session stops, the person is told to check their phone, and it never reconnects by itself). There is no consent screen (§8, Adarsh 2026-10-22): the privacy notice and help name the risk, and linking is the person's own deliberate act. It's the person's choice.
- **Third parties' data** (§8): stored minimally (text, a display name, 60 days), never shared outside the person's own answers. Read, it reaches the parent's own consumer AI account, which may train on it (T21). Legal check pending.
- **Session keys** can read everything the person's account receives, not just picked groups. Mitigations: §3, KMS, gateway-only, no logs, and the allowlist drop before storage. A compromised gateway could read all of it while the session lives: that's T33.
- **Breakage.** WhatsApp protocol changes can break Baileys for both the Otie number and these sessions.

**Accepted by Adarsh, 2026-10-22 (any phone, no limit, child phones), legal check pending:**

- **A parent can read another adult's groups** (a spouse's, a relative's) if they have that phone in hand long enough to scan the QR or type the code. Otie doesn't check whose account it is; the "whose phone" answer is the parent's word. Mitigations: linking shows on that phone under Linked devices like any other device, and its owner can log it out there (which ends the link, `logged_out`); an account can be live only once in Otie (`already_linked`); "Someone else" links stay private to the linker. Same ban risk (above) for that account.
- **A child's phone carries children's data** (DPDP s.9; T15, Q10): the child's own groups and other children's messages in them. The linking parent is taken as the consenting parent. That is **pending the legal check (Q26)**. Mitigations: children never read; only the family's parents see it; it ends when the child leaves or is removed; same 60-day retention, delete and fencing as every link.
- **No limit, so gateway memory grows with every link.** Each linked phone is one always-on socket, planned at 5 MB and up to 15 MB. If parents link 2–3 phones each, 100 users can reach 120 sessions and 1.8 GB worst case, which no longer fits beside the stack on the t4g.medium. A t4g.large is +$31 a month, which breaks the ~$60–70 budget (§12, cost-model.md). **The watch is `/health`** (`ownWhatsApp: {sessions, linked}`, numbers only) beside the process RSS.

### 11. Ops kill switch

`OWN_WA_READ` (gateway, toolhost and portal). **Enabled by default**; `OWN_WA_READ=0` is for emergencies (a protocol break, a ban wave). It stops the gateway opening personal sockets (open ones are closed with `end`, never `logout`, so they resume when it's turned back on), hides the read tool, and the portal says linking is paused. Stored data and choices are kept. It is not a product gate: each person still decides for themself.

**Decided (Adarsh, 2026-10-22), as built:**
- **People who already linked see "paused".** While the switch is off, Connections shows them a paused state, with Unlink and Delete still working. A parent with nothing linked or saved sees no section at all (`ownWhatsAppShown`).
- **Groups can't be changed while paused.** `pick` answers `paused`, like `link` and `relink` (`runOwnWhatsApp`). Unlink and delete are the only actions that still run.
- Both are pinned by `apps/web/lib/own-whatsapp.test.ts` ("paused" refusals and the paused view).

### 12. Cost (2026-10-21, `node scripts/cost-model.mjs`)

Each linked person is one always-on socket on the gateway (the shared t4g.medium, ADR-0012 v1).

- **Measured floor:** 0.5–0.8 MB RSS per idle Baileys socket (`pnpm --filter @rift/channels measure-memory`, 50 and 200 sockets against a silent local server, Node 24). That is the library and connection only.
- **Planning figure: 5 MB per live session; worst case 15 MB.** These are estimates: a paired account adds Signal sessions, group sender keys (via the 5-minute key cache), LID mappings and retry caches. Replace them with the gateway's RSS once real sessions run (`/health` should report the session count).
- **Assumptions:** 80% of users are parents, half of them link, 4 groups each, 30 messages per group a day, 60 days kept, 400 bytes per row.

| Users | Sessions | Gateway memory floor / plan / worst | Messages stored a day | Rows kept | Table size | Fits the server | KMS a month (one data key per session) | Box starts |
|---|---|---|---|---|---|---|---|---|
| 50 | 20 | 16 / 100 / 300 MB | 2,400 | 144,000 | 55 MB | yes (~1.5 GB free, assumed) | $0.00 (≈ $0.002) | 0 |
| 100 | 40 | 32 / 200 / 600 MB | 4,800 | 288,000 | 110 MB | yes | $0.00 (≈ $0.004) | 0 |
| 100, everyone links, 100 messages a group a day | 80 | 64 / 400 / 1,200 MB | 32,000 | 1.92 M | 732 MB | yes | $0.01 (≈ $0.008) | 0 |

- **Memory, disk, Boat: no line moves.** It fits the existing server, adds no vendor, and adds 0 Boat starts. Reads happen inside turns the person starts. The decryption CPU (every message the account receives, not just picked groups) is negligible.
- **KMS: about $0.00–0.01 a month** (2026-10-22, §3). A linked account writes Signal keys for every message it receives in every chat, not only picked groups (assumed 1,000 a day for a busy parent). With one data key per session these are sealed locally; KMS sees one `GenerateDataKey` per pairing and one `Decrypt` per session start (about 32 requests a session a month, assuming a gateway restart a day). As first built, each write was a `GenerateDataKey`: +$1.82 a month at 50 users and +$3.65 at 100, on a 50-user stack already ~$2.50 over the soft ceiling.
- **When it would cost money:** if live sessions measure above ~37 MB each at 40 sessions, or the stack's own use grows, the server needs a t4g.large (+$31 a month), which breaks the budget. The cost-model prints this, with "Fits the server" turning "no".
- **Several phones per parent** (2026-10-22, no limit): the cost model's second table has parents linking 2 or 3 phones each. At 100 users and 3 phones, 120 sessions are 1.8 GB worst case: "no", +$31 a month. At 2 phones (80 sessions) it fits. See §10 for the watch.

### 13. Out of scope (later, each a separate decision)

One-to-one chats; media; sending anything (DEC-16's replies); `fetchMessageHistory` for holes; feeding Family Week and School (C15, designed in §6); the Connections page UI (another package wires it to the API in `apps/web/lib/own-whatsapp.ts`).

## As built (feat/own-whatsapp-read, 2026-10-22)

First built one link per person, for their own number only; where the next section ("any phone") differs, it wins.

- **Database** (migrations 0095–0096; `packages/db/src/own-whatsapp.ts`, README "Your own WhatsApp"): `own_wa_links` (one row per person; new `session_id` per pairing; `lock_no`), `own_wa_auth`, `own_wa_chats` (pick, `disconnected_at`, cursor, gap), `own_wa_messages`. All system-only. Portal functions `own_wa_request_link`, `own_wa_state`, `own_wa_chats_mine`, `own_wa_set_picked`, `own_wa_unlink`, `own_wa_forget`; toolhost `own_wa_messages_for_me`; gateway `gw_own_wa_*`. Migrations numbered after launch's 0094; other branches may add migrations too, so renumber on merge.
- **Read-only socket** (`packages/channels/src/whatsapp/read-only.ts`): `readOnlyView` copies `ev.on`, `user`, `groupFetchAllParticipating`, `requestPairingCode`, `logout`, `end` into a frozen object; `makeReadOnlyBaileysSocket` builds the real socket behind it (`markOnlineOnConnect: false`, `syncFullHistory: false`, history types `INITIAL_BOOTSTRAP` and `RECENT` only). `ownWaContent` turns a group message into text, delete or edit.
- **Gateway** (`apps/gateway/src/own-whatsapp/`): `OwnWaManager` polls `gw_own_wa_sessions` every 5 s, locks with `PgSessionLocks`, starts an `OwnWaSession` per session, logs out and closes sessions the person unlinked, refreshes picked groups every 15 s. `startOwnWaRetention` runs the retention sweep hourly from gateway start, whatever the kill switch or the driver. Live messages wait until the link is confirmed, so the offline backlog after a restart is kept. `OwnWaSession` writes the QR (60 s) or the pairing code (3 min, for the person's own number), checks the account number on open, lists groups (on open, on group changes, every 6 h; community parent groups skipped), stores picked-group messages through `scrubSecrets`, handles deletes and edits, and on relink stores history only after each chat's cursor and closes the gap when the history reaches it. 401 and 403 end the session like an unlink; 515 reconnects at once; other closes back off. It runs only with `WA_DRIVER=baileys`: the simulator has no linked devices.
- **Leaving, removal** (migrations 0097–0098): `end_household_membership` (leave, admin handover, close, remove) and `redeem_household_invite` (a lone parent joining another family as a child) call `own_wa_end` for a parent, with `left_household` or `removed`; `own_wa_links_end_reason` allows both. Relinking then fails `not_allowed` while the person has no family. Starting a new family of their own (`ensure_my_household`, offered on their next sign-in) makes them its admin, so they may link again there; their old picked groups then resume from their cursors. No gateway change: a session gone from `gw_own_wa_sessions` is logged out on the next poll (tested in `session.test.ts`).
- **Kill switch:** `OWN_WA_READ=0` on the gateway (no sessions), the toolhost (`v1Tools({ ownWhatsApp: false })`) and the portal (link and pick answer `paused`; unlink and delete still work).
- **Tool:** `whatsapp_chats_read` (`packages/tools/src/tools/own-whatsapp.ts`), `untrusted("apps.read")`, result `source: "whatsapp chat"`; the toolhost fences with the result's source (`ToolResult.source`, default `tool result`). In `V1_TOOLS`, so the box's CLI may call it.
- **Portal API for the Connections page** (`apps/web/app/api/own-whatsapp/route.ts`, `apps/web/lib/own-whatsapp.ts`). The Connections page uses it (below).
  - `GET /api/own-whatsapp` → `{enabled, canLink, status: "none"|"pairing"|"linked"|"ended", method, qrSvg, pairingCode, pairingExpiresAt, linkedAt, endedAt, endReason, chats: [{id, name, size, picked, disconnectedAt, gap: {from, to}|null, savedMessages, lastMessageAt}]}`. Poll every 2–3 s while `pairing`. The QR comes as an SVG string drawn server-side (same `qrcode` package as `/start/whatsapp`).
  - `POST /api/own-whatsapp` (same origin, JSON): `{action: "link", method: "qr"|"code"}`, `{action: "pick", chatIds: [...]}` (the whole set), `{action: "unlink"}`, `{action: "delete", chatId: "<id>"|null}`. Answers `{ok: true, picked?, deleted?}` or 409 `{ok: false, reason}` with `not_allowed` (not a parent), `no_number` (no verified WhatsApp), `unknown_chat`, `paused` (kill switch).
  - **To wire (WP4 and WP9):** N8 (linked device row, chips, Change groups, Unlink), N9 (group picker), O3 (onboarding step 3 "Your WhatsApp · Link", parents only), no consent copy (dropped 2026-10-22, §8: no consent screen; the privacy notice and help carry it), the `disconnected <date>` and "may be missing" states, "Delete saved messages" per group and "Delete all", the end reasons (`other_account`: "That wasn't your own number", `forbidden`: "WhatsApp refused the link; check your phone", `pair_expired`), and "paused" when `enabled` is false.
- **Connections page** (`apps/web/app/connections/own-whatsapp.tsx`, 2026-10-22 on `feat/otie-ui-wiring`; N8 and N9 wired; O3 wired later the same day, see "As built: onboarding"): in the WhatsApp card, for parents only. The first state is read on the server (`loadOwnWhatsApp`); after that the component uses the route and polls `GET` every 2.5 s only while `pairing`. Link goes straight to the choice of QR or code (no consent screen since 2026-10-22, §8), then the QR or code with the Linked devices steps. On `linked` it opens the picker, `/connections?groups=1` (a drawer, the whole set saved at once). It draws the end reasons, each saved group's "Disconnected <date>" and "may be missing" stretch, Unlink (says what was saved stays) and "Delete" per group or all, each confirmed (deleted now, out of backups within 14 days). **Kill switch off:** the section is hidden unless the person still has a link or saved messages; then it shows "paused" with only Unlink and Delete, which still work (§11).
- **Session data key** (migrations 0099–0100; `@rift/crypto` `SessionDataKey`; `apps/gateway/src/own-whatsapp/auth-store.ts`): `own_wa_links.auth_key`; `gw_own_wa_auth_key_get` and `gw_own_wa_auth_key_set` (keeps the first key a session gets, never replaces it, refused once the session ended); `own_wa_end` and `own_wa_request_link` clear it. `OwnWaSession` resolves it once per start (`sessionAuthKey`), not per reconnect, and destroys it on stop. `PgOwnAuthStore` reads version 1 and 2 envelopes and writes version 2.
- **Tests:** `packages/db/src/own-whatsapp.test.ts` (no grants, parents only, own number, allowlist in SQL, unlink keeps data, relink resume and gap, delete, retention), `packages/channels/src/whatsapp/read-only.test.ts` (no send members, type-level and at runtime), `apps/gateway/src/own-whatsapp/session.test.ts` (500-message burst: 0 turns, chat rows, outbox rows or conversations, no send-like call; secrets redacted; other account refused; portal unlink logs out and keeps messages; relink history without duplicates; 401; envelopes bound to the session; a source scan of the module), `packages/tools/src/own-whatsapp.test.ts` (taint, `whatsapp chat` fence, private only, own groups only, disconnected label, kill switch), `apps/web/lib/own-whatsapp.test.ts`.
- **Not built:** feeding Family Week and School (C15); one-to-one chats; simulator support for linked devices; anything that sends. (Onboarding, O3, was deferred here; wired 22 Oct, below.)

## As built: any phone, many per parent (feat/own-wa-any-phone, 2026-10-22, Adarsh's decisions of that day)

- **Fix first:** `redeem_household_invite` (migration 0101, body from 0098) ran its `role_taken` and `unknown` checks after deleting the person's own lone membership and unsharing their plan; those early returns still committed the delete, leaving a lone parent in no family with their WhatsApp linked. Every refusal now comes before any change (DB tests for both paths).
- **Database** (migrations 0102–0103): `own_wa_links` has its own `id` (kept across relinks; `session_id` is still new per pairing), `user_id` (the linker, many rows each), `whose` (`mine`, `child`, `other`; existing rows became `mine`), `child_member_id` (`household_members.id`, set null if the member goes), `household_id` (the family it was linked in), `label` (≤ 40), `pairing_number` (E.164, only until linked or ended) and `account_hash` (SHA-256 of the account's number, only while linked; a partial unique index on live links). `own_wa_chats.link_id` (unique per link and group). End reasons added: `already_linked`, `otie_number`, `child_left`.
  - Portal: `own_wa_request_link(method, whose, child, label, number)` (returns the link id), `own_wa_relink(link, method, number)` (linker only; a new session and no data key), `own_wa_links_mine` (replaces `own_wa_state`; QR and code only to the linker), `own_wa_children`, `own_wa_chats_mine` (with `link_id`), `own_wa_set_picked(link, chats)`, `own_wa_unlink(link)`, `own_wa_forget(link, chat)` (all of an ended link removes the link), `own_wa_can_read`. Who sees a link: `own_wa_visible_links` (the linker; and the family's parents for a child's phone). `no_number` is gone: no verified number of one's own is needed.
  - Toolhost: `own_wa_messages_for_me(chats[], since, limit)`, parents only, over the visible links.
  - Gateway: `gw_own_wa_sessions` returns the link id and the typed number (code pairings only); `gw_own_wa_linked` refuses `already_linked` (also on the unique-index race) and no longer compares numbers; every `gw_own_wa_*` joins chats by link. `own_wa_end_link` ends one link; `own_wa_end` ends all of a person's; `own_wa_end_child` ends a child's phone links from `end_household_membership` (copied from 0098).
- **Gateway:** no number check; Otie's own number (`WA_RIFT_NUMBER`) is refused on open (`otie_number`) and the device logged out; an `already_linked` answer logs that device out too. A code pairing uses `pairingNumber`. Sessions are still keyed by session id, so several per parent need no change. **`/health`** has `ownWhatsApp: {sessions, linked}` from `OwnWaManager.counts()` (numbers only; `null` when they don't run here).
- **Tool:** each group carries `phone` (label, "your phone", "<child>'s phone", "another phone"); a name matching the same group on two phones returns both; children and former parents get the not-linked answer.
- **Portal** (`/api/own-whatsapp`, `apps/web/lib/own-whatsapp.ts`, Connections): `GET` → `{enabled, canLink, children: [{id, name}], phones: [{id, whose, childId, childName, label, title, mine, linkedBy, status, method, qrSvg, pairingCode, pairingExpiresAt, linkedAt, endedAt, endReason, chats}]}`. `POST` actions: `link` (`method`, `whose`, `childId`, `label`, `number`), `relink` (`linkId`, `method`, `number`), `pick` (`linkId`, `chatIds`), `unlink` (`linkId`), `delete` (`linkId`, `chatId` or null). New refusals: `bad_number`, `unknown_link`, `unknown_child`, `bad_label`. The picker is `/connections?groups=<phone id>`. Connections ("Linked WhatsApp") lists every phone with whose it is, its label, its status, its groups, Change groups, Link again (linker only), Unlink and Delete, and "Link another WhatsApp" (whose phone, an optional name, then QR or a code with the number). The other parent sees the family's child phones. Paused works per phone. Someone who is no longer a parent but has links or saved messages gets a delete-only view.
- **Tests:** DB (many links per person; a child's phone shared with both parents, not children; "Mine" private; `already_linked`; per-link unlink, relink, delete; leaving ends all of a person's links; a child leaving ends their phone's links; former parents delete but don't read; migration 0102 turns existing rows into `mine`), gateway (no number check, `already_linked`, Otie's number, several sessions per parent and `counts()`, the typed number used for a code and never logged, `/health` counts; the no-send and no-box-per-message tests unchanged), tool (phone labels, child phones for both parents, none for children), web (unit, and the visual run with a second phone and a child's phone seeded).

## As built: onboarding (O3, feat/otie-ui-onboarding, 2026-10-22)

- **Where:** the accounts step of sign-up (`/start/accounts`), as "Your WhatsApp groups (optional)" under the mail and calendar accounts, where Shaurya's design draws "Your WhatsApp · Link". Parents only: admin and co-admin reach that step (children never do), and it shows only when `canLink` and the kill switch allow it (`ownWhatsAppShown`).
- **Same flow as Connections, one copy:** `OwnWhatsApp` (whose phone, an optional name, QR or a code, then the QR or code with the Linked devices steps), and on `linked` the picker `GroupPicker` in the drawer `/start/accounts?groups=<phone id>`. The component takes a `base` page (default `/connections`) for the picker's URL and where Save and Cancel return. No consent screen (§8, 2026-10-22). Groups, never chats.
- **Skippable:** Continue still needs only a mail or calendar account; linking can wait for Connections. It is not a step of its own, which would need a new `onboarding_step` value (a migration).
- **Profile card:** "WhatsApp groups · N groups" counts the groups actually picked on linked phones.
- **Tests:** `visual.spec.ts` seeds Priya at the accounts step with her own phone linked and two of four groups picked, and captures `/start/accounts` and `/start/accounts?groups=<her phone>` at 1440, 820 and 390.

## Consequences

- Positive: parents get the groups that matter to them into Otie without anyone adding a bot. No box cost per message, no send path, and the person controls linking, picking, unlinking and deletion.
- Negative / accepted risks: §10. A new class of secret (personal session keys) on the gateway. Third parties' messages stored for 60 days, pending the legal check.
- Follow-ups: legal check (Q26, founders); measure live session memory (Adarsh, first week); C15 batch feed (after Q26). Onboarding step 3 (O3) is done (WP9, 22 Oct).

## Validation

- `/health` (built 2026-10-22: `ownWhatsApp: {sessions, linked}`): linked-phone sessions running and linked, beside the process RSS (no per-parent limit, so this is the memory watch, §10); sessions ended `forbidden` (403) or `logged_out` (401) from `audit_events`; messages stored per day. Alert on any `forbidden`, and when RSS per session passes ~12 MB or sessions pass 80 on the t4g.medium.
- Revisit if: any person's number is banned while linked; the measured RSS per session passes 20 MB; Q26 rules out storing third parties' messages (then: summaries only with no raw text, or drop it).

## References

- [ADR-0002](0002-messaging-channel.md) §3, §8; [ADR-0015](0015-identity-and-onboarding-linkage.md); [ADR-0010](0010-action-policy-and-approvals.md) §4 and as built (taint)
- [threat model](../security/threat-model.md) T33–T37
- [platform-constraints.md](../research/platform-constraints.md) §2–3, §6 (WhatsApp terms, PDPA, DPDP)
- Baileys 7.0.0-rc14 (MIT): `lib/Socket/chats.js` (history sync gating), `lib/Utils/process-message.js` (history notifications), `lib/Socket/messages-recv.js` (`fetchMessageHistory`), `lib/Socket/groups.js` (`groupFetchAllParticipating`)
- [cost-model.md](../engineering/cost-model.md), `scripts/cost-model.mjs`
